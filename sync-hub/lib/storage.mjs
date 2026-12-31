import { mkdirSync, readFileSync, openSync, closeSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dictionary, entries, record } from './values.mjs'

const tables = ['devices', 'fixedRanges', 'projectPages', 'syncSettings', 'syncTitlePolicies']
const docKey = (table, id) => JSON.stringify([table, id])
const rootKey = '[]'
const subscriptionKey = '["subscriptions"]'

function initialize(source) {
  if (!record(source) || (source.version !== undefined && source.version !== 1) || !record(source.devices)) {
    throw Error('Invalid or unsupported Hub snapshot')
  }
  const state = { ...source }
  for (const table of tables) {
    if (Object.hasOwn(source, table) && (!record(source[table]) || !Object.values(source[table]).every(record))) {
      throw Error('Invalid Hub snapshot section: ' + table)
    }
    state[table] = Object.assign(dictionary(), source[table])
  }
  if (Object.hasOwn(state, 'subscriptions') && !record(state.subscriptions)) throw Error('Invalid Hub subscriptions')
  state.subscriptions ??= { version: 2, subscriptions: [], updatedAt: '' }
  return state
}

// 保持已有 hub_records 的二级键。仅替换变化的行，旧服务可直接读回切换后的更新。
function parts(table, item) {
  const rows = new Map()
  const put = (name, value) => rows.set(JSON.stringify(name), JSON.stringify(value))
  const body = { ...item }
  if (table === 'devices') {
    if (item.periods) {
      body.periods = {}
      for (const [name, period] of entries(item.periods)) {
        const values = { ...period }
        for (const kind of ['sessions', 'projects']) {
          if (!period[kind]) continue
          values[kind] = {}
          for (const [key, row] of entries(period[kind])) put(['periods', name, kind, key], row)
        }
        put(['periods', name], values)
      }
    }
    if (item.history) {
      body.history = { ...item.history }
      for (const series of ['daily', 'dailyTotals', 'monthly']) {
        if (!Array.isArray(item.history[series])) continue
        body.history[series] = []
        item.history[series].forEach((row, i) => put(['history', series, i], row))
      }
    }
  } else if (table === 'fixedRanges' || table === 'projectPages') {
    if (item.ranges) {
      body.ranges = {}
      for (const [range, values] of entries(item.ranges)) put(['ranges', range], values)
    }
    if (item.pages) {
      body.pages = []
      for (const [index, page] of item.pages.entries()) {
        const keys = page.map(row => {
          const key = row.slice(0, -1)
          put(['detail', ...key], row.at(-1))
          return key
        })
        body.pages.push([])
        put(['pages', index], keys)
      }
    }
  }
  put([], body)
  return rows
}

function materialize(rows) {
  const item = JSON.parse(rows.get(rootKey))
  const nested = []
  for (const [address, payload] of rows) {
    const [part, key, field, id] = JSON.parse(address)
    if (!part || part === 'detail') continue
    if (part === 'pages' && Number.isInteger(key) && key >= 0 && key < item.pages.length) {
      item.pages[key] = JSON.parse(payload).map(parts => [...parts,
        JSON.parse(rows.get(JSON.stringify(['detail', ...parts])))])
    } else if (part === 'history' && ['daily', 'dailyTotals', 'monthly'].includes(key)
        && Number.isSafeInteger(field) && field >= 0 && field < rows.size) {
      item.history[key][field] = JSON.parse(payload)
    } else if ((part === 'periods' || part === 'ranges') && field === undefined) {
      // 项目与会话名是外部输入，包括和原型属性同名的合法字符串。
      Object.defineProperty(item[part], key, { value: JSON.parse(payload), enumerable: true, writable: true, configurable: true })
    } else if (part === 'periods' && ['sessions', 'projects'].includes(field) && typeof id === 'string') {
      nested.push([key, field, id, payload])
    } else throw Error('Invalid Hub record')
  }
  for (const [period, field, key, value] of nested) {
    if (!Object.hasOwn(item.periods, period) || !Object.hasOwn(item.periods[period], field)) {
      throw Error('Invalid period detail')
    }
    Object.defineProperty(item.periods[period][field], key, { value: JSON.parse(value), enumerable: true, writable: true, configurable: true })
  }
  return item
}

function load(db) {
  const index = new Map()
  for (const row of db.prepare('SELECT name,part,value FROM hub_records ORDER BY rowid').iterate()) {
    if (!index.has(row.name)) index.set(row.name, new Map())
    index.get(row.name).set(row.part, row.value)
  }
  const state = initialize(materialize(index.get(rootKey)))
  state.subscriptions = materialize(index.get(subscriptionKey))
  for (const [name, rows] of index) {
    if (name === rootKey || name === subscriptionKey) continue
    const [section, key] = JSON.parse(name)
    if (!tables.includes(section) || typeof key !== 'string') throw Error('Unknown Hub record type')
    state[section][key] = materialize(rows)
  }
  return { state: initialize(state), index }
}

function fileStore(file, clean) {
  let raw
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const state = initialize(raw?.trim() ? JSON.parse(raw) : { version: 1, devices: {} })
  function save(next) {
    const temp = file + '.' + randomUUID() + '.tmp'
    mkdirSync(dirname(file), { recursive: true })
    try {
      writeFileSync(temp, JSON.stringify(next) + '\n', { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temp, file)
    } catch (error) {
      try { unlinkSync(temp) } catch {}
      throw error
    }
  }
  if (clean(state)) save({ ...state, savedAt: new Date().toISOString() })
  return { state, save, close() {} }
}

export function openStore(file, clean) {
  if (!file.endsWith('.sqlite')) return fileStore(file, clean)
  mkdirSync(dirname(file), { recursive: true })
  closeSync(openSync(file, 'a', 0o600))
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=2000')
    const format = db.prepare('PRAGMA user_version').get().user_version
    if (![0, 1].includes(format)) throw Error('Unsupported Hub database version')
    if (!format && db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()) throw Error('Unknown database format')
    if (db.prepare('PRAGMA journal_mode=WAL').get().journal_mode !== 'wal') throw Error('Hub requires WAL support')
    db.exec('PRAGMA synchronous=FULL')
    if (!format) {
      db.exec('BEGIN IMMEDIATE')
      db.exec('CREATE TABLE hub_metadata (revision INTEGER NOT NULL,digest TEXT); INSERT INTO hub_metadata VALUES (0,NULL)')
      db.exec('CREATE TABLE hub_records (name TEXT NOT NULL,part TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY (name,part))')
      db.exec('PRAGMA user_version=1')
    }
    const loaded = format ? load(db) : { state: initialize({ version: 1, devices: {} }), index: new Map() }
    const { state, index } = loaded
    let serial = db.prepare('SELECT revision FROM hub_metadata').get().revision
    const bump = db.prepare('UPDATE hub_metadata SET revision=? WHERE revision=?')
    const remove = db.prepare('DELETE FROM hub_records WHERE name=? AND part=?')
    const erase = db.prepare('DELETE FROM hub_records WHERE name=?')
    const put = db.prepare('INSERT INTO hub_records(name,part,value) VALUES(?,?,?) ON CONFLICT(name,part) DO UPDATE SET value=excluded.value')

    // 调用方先在隔离的副本上计算变更。事务提交后才允许修改缓存和对外发布。
    function save(next, previous) {
      const dirty = new Map()
      const deleted = []
      if (previous?.subscriptions !== next.subscriptions) dirty.set(subscriptionKey, parts('', next.subscriptions))
      const header = { ...next }
      delete header.subscriptions
      for (const table of tables) {
        header[table] = {}
        if (previous?.[table] === next[table]) continue
        for (const [key, value] of entries(next[table])) {
          if (previous?.[table][key] !== value) dirty.set(docKey(table, key), parts(table, value))
        }
        for (const key of Object.keys(previous?.[table] || {})) {
          if (!Object.hasOwn(next[table], key)) deleted.push(docKey(table, key))
        }
      }
      dirty.set(rootKey, parts('', header))
      if (!db.isTransaction) db.exec('BEGIN IMMEDIATE')
      try {
        if (bump.run(serial + 1, serial).changes !== 1) throw Error('Hub database modified by another connection')
        for (const name of deleted) erase.run(name)
        for (const [name, rows] of dirty) {
          const prior = index.get(name)
          if (prior) for (const key of prior.keys()) if (!rows.has(key)) remove.run(name, key)
          for (const [key, value] of rows) if (prior?.get(key) !== value) put.run(name, key, value)
        }
        db.exec('COMMIT')
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
      serial++
      deleted.forEach(name => index.delete(name))
      for (const [name, rows] of dirty) index.set(name, rows)
    }

    if (clean(state) || !format) save(state)
    return { state, save, close: () => db.close() }
  } catch (error) {
    db.close()
    throw error
  }
}
