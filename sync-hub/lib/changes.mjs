import { randomUUID } from 'node:crypto'
import { bytes, failure, maxBytes, record } from './values.mjs'

const invalid = () => failure(400, 'invalid_upload_delta')
const keyOf = part => part.replace(/~[01]/g, s => s === '~0' ? '~' : '/')
const pointer = (prefix, key) => prefix + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1')
const container = value => value !== null && typeof value === 'object'

// 仅在副本上应用补丁。路径中的原型名称只当普通 JSON 字段处理。
export function applyChanges(copy, operations) {
  for (const step of operations) {
    const { op, path, value } = step || {}
    if (!['add', 'remove', 'replace'].includes(op) || typeof path !== 'string'
      || (op !== 'remove' && !Object.hasOwn(step, 'value'))) throw invalid()
    if (!path) {
      if (op === 'remove') throw invalid()
      copy = value
      continue
    }
    if (path[0] !== '/' || /~(?!0|1)/.test(path)) throw invalid()
    const parts = path.slice(1).split('/').map(keyOf)
    const last = parts.pop()
    let target = copy
    for (const key of parts) {
      if (!container(target) || !Object.hasOwn(target, key)) throw invalid()
      target = target[key]
    }
    if (!container(target) || (op !== 'add' && !Object.hasOwn(target, last))) throw invalid()
    if (Array.isArray(target)) {
      if (last !== '-' && !/^(0|[1-9]\d*)$/.test(last)) throw invalid()
      const index = last === '-' ? target.length : Number(last)
      if (index > target.length) throw invalid()
      if (op === 'replace') target[index] = value
      else if (op === 'add') target.splice(index, 0, value)
      else target.splice(index, 1)
    } else if (op === 'remove') delete target[last]
    else Object.defineProperty(target, last, { value, enumerable: true, writable: true, configurable: true })
  }
  return copy
}

export function differences(previous, current) {
  const patch = []
  function diff(path, left, right) {
    if (left === right) return
    if (Array.isArray(left) && Array.isArray(right) && left.length === right.length) {
      right.forEach((item, index) => diff(path + '/' + index, left[index] ?? null, item ?? null))
    } else if (record(left) && record(right)) {
      const whole = /\/(sessions|projects)$/.test(path)
      for (const key of Object.keys(left)) {
        if (left[key] !== undefined && (!Object.hasOwn(right, key) || right[key] === undefined)) {
          patch.push({ op: 'remove', path: pointer(path, key) })
        }
      }
      for (const [key, item] of Object.entries(right)) {
        if (item === undefined) continue
        const child = pointer(path, key)
        if (!Object.hasOwn(left, key) || left[key] === undefined) patch.push({ op: 'add', path: child, value: item })
        else if (!whole) diff(child, left[key], item)
        else if (JSON.stringify(left[key]) !== JSON.stringify(item)) patch.push({ op: 'replace', path: child, value: item })
      }
    } else patch.push({ op: 'replace', path, value: right })
  }
  diff('', previous, current)
  return patch
}

// 只有请求增量上传的旧客户端需要基准。重启后要求重新上传完整快照。
export class Uploads {
  #cache = new Map()
  #bytes = 0

  forget(id) {
    this.#bytes -= this.#cache.get(id)?.length || 0
    this.#cache.delete(id)
  }

  remember(id, raw) {
    this.forget(id)
    const json = JSON.stringify(raw)
    const length = Buffer.byteLength(json)
    if (length > maxBytes) return
    while (this.#bytes + length > maxBytes * 16 || this.#cache.size >= 32) this.forget(this.#cache.keys().next().value)
    const revision = randomUUID()
    this.#cache.set(id, { json, length, revision })
    this.#bytes += length
    return { version: 1, revision }
  }

  expand(update) {
    const { deviceId, baseRevision, patch } = update || {}
    if (!deviceId || typeof deviceId !== 'string' || typeof baseRevision !== 'string'
      || !Array.isArray(patch) || patch.length > 20000) throw invalid()
    if (bytes(update) > maxBytes) throw failure(413, 'payload_too_large')
    const base = this.#cache.get(deviceId)
    if (!base || base.revision !== baseRevision) throw failure(409, 'upload_baseline_mismatch')
    const result = applyChanges(JSON.parse(base.json), patch)
    if (!record(result) || String(result.deviceId || result.id || '') !== deviceId) throw invalid()
    if (bytes(result) > maxBytes) throw failure(413, 'payload_too_large')
    return result
  }
}
