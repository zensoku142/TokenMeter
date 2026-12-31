import { randomBytes } from 'node:crypto'
import { failure, record, validDay } from './values.mjs'

const currencies = new Set('USD AUD BRL CAD CHF CNY EUR GBP HKD INR JPY KRW SGD TRY TWD'.split(' '))
const list = value => Array.isArray(value) ? value : []
const clean = value => String(value ?? '').trim()
const lower = value => clean(value).toLowerCase()
const date = value => validDay(clean(value)) ? clean(value) : null
const amount = value => Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0
const identifier = (row, kind) => clean(row.id) || [kind, Date.now(), randomBytes(2).toString('hex')].join('_')

function currency(value) {
  const code = clean(value).toUpperCase()
  if (code && !currencies.has(code)) throw failure(400, 'bad_request', { message: 'unsupported currency: ' + code })
  return code
}

function icon(value) {
  const prefix = 'data:image/png;base64,'
  if (typeof value !== 'string' || value.length > 24576 || !value.startsWith(prefix)) return ''
  const data = value.slice(prefix.length)
  if (data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return ''
  const png = Buffer.from(data, 'base64')
  if (png.length < 33 || png.toString('hex', 0, 24) !== '89504e470d0a1a0a0000000d494844520000004000000040') return ''
  let image = false
  for (let pos = 33; pos + 12 <= png.length;) {
    const size = png.readUInt32BE(pos)
    const chunk = png.toString('latin1', pos + 4, pos + 8)
    pos += size + 12
    if (chunk === 'IDAT' && size) image = true
    if (chunk === 'IEND') return image && !size && pos === png.length ? value : ''
  }
  return ''
}

function plan(row) {
  return {
    planName: clean(row.planName),
    amountMinor: amount(row.amountMinor),
    currency: currency(row.currency) || 'USD',
    interval: lower(row.interval) === 'year' ? 'year' : 'month',
    intervalCount: Math.min(24, amount(row.intervalCount) || 1),
    autoRenew: row.autoRenew !== false,
  }
}

function endOfTerm(term) {
  if (term.endDate || term.autoRenew) return term.endDate
  const [year, month, day] = term.startDate.split('-').map(Number)
  const months = term.intervalCount * (term.interval === 'month' ? 1 : 12)
  // 月末开通的套餐按目标月最后一天截断。
  const end = new Date(Date.UTC(year, month + months, 0))
  end.setUTCDate(Math.min(day, end.getUTCDate()))
  return end.toISOString().slice(0, 10)
}

function terms(row) {
  const result = new Map()
  function accept(item, legacy = false) {
    if (!record(item)) return
    const startDate = date(item.startDate)
    if (!startDate) return
    const id = legacy ? 'per_1' : identifier(item, 'per')
    if (result.has(id)) return
    const term = { id, ...plan(item), startDate, endDate: null, nextRenewalOverride: null }
    const end = date(item.endDate)
    if (end && end > startDate) term.endDate = end
    const change = date(item.nextRenewalOverride)
    if (change && change > startDate && (term.autoRenew || (end && change < end))) term.nextRenewalOverride = change
    result.set(id, term)
  }
  for (const item of list(row.periods)) accept(item)
  if (!result.size) accept(row, true)
  const sorted = [...result.values()].sort((a, b) => a.startDate.localeCompare(b.startDate))
  for (let index = 1; index < sorted.length; index++) {
    const term = sorted[index - 1]
    const boundary = sorted[index].startDate
    const stop = endOfTerm(term)
    if (stop && stop <= boundary) continue
    term.endDate = boundary
    term.autoRenew = false
    if (term.nextRenewalOverride >= boundary) term.nextRenewalOverride = null
  }
  return sorted
}

function payments(row) {
  const items = []
  for (const entry of list(row.topUps)) {
    const day = date(entry?.date)
    if (!day) continue
    const credit = Number(entry.creditAmountMinor)
    const creditAmountMinor = Number.isFinite(credit) && credit > 0 ? Math.round(credit) : null
    items.push({
      id: identifier(entry, 'top'), date: day, amountMinor: amount(entry.amountMinor), creditAmountMinor,
      creditCurrency: creditAmountMinor === null ? '' : currency(entry.creditCurrency),
    })
  }
  return items.sort((a, b) => b.date.localeCompare(a.date))
}

function subscription(row) {
  if (!record(row) || !clean(row.provider)) return
  const provider = lower(row.provider)
  const custom = provider === 'custom'
  const topup = lower(row.kind) === 'topup'
  const periods = topup ? [] : terms(row)
  const topUps = topup ? payments(row) : []
  if (!periods.length && !topUps.length) return

  const bind = !custom && lower(row.bindingMode) !== 'none'
  const account = bind ? row.binding : null
  const result = {
    id: identifier(row, 'sub'), provider, customName: custom ? clean(row.customName) : '', customColor: '',
    kind: topup ? 'topup' : 'subscription', bindingMode: bind ? 'account' : 'none',
    binding: {
      profileName: clean(account?.profileName), accountKey: clean(account?.accountKey),
      accountEmail: lower(account?.accountEmail),
    },
    periods, topUps, note: clean(row.note), updatedAt: clean(row.updatedAt) || new Date().toISOString(),
  }
  if (!bind && typeof row.customAccountName === 'string' && row.customAccountName.trim()) {
    result.customAccountName = row.customAccountName.trim()
  }
  if (custom) {
    const customIcon = icon(row.customIcon)
    if (/^#[\da-f]{6}$/.test(lower(row.customColor))) result.customColor = lower(row.customColor)
    if (customIcon) {
      result.customIcon = customIcon
      if (row.customIconMonochrome === true) result.customIconMonochrome = true
    }
  }
  const { id: _term, ...latest } = periods.at(-1) || { ...plan(row), startDate: null, endDate: null, nextRenewalOverride: null }
  return { ...result, ...latest }
}

export function subscriptions(previous, input) {
  const rows = input?.subscriptions
  if (!Array.isArray(rows)) throw failure(400, 'bad_request', { message: 'subscriptions must be an array' })
  const stored = clean(previous.updatedAt)
  if (stored && clean(input.baseUpdatedAt) !== stored) throw failure(409, 'stale_write', previous)
  // 先检查所有币种，不能把未知单位静默记成美元，或因条目无效而跳过错误。
  const unique = new Map()
  for (const row of rows) {
    currency(row?.currency)
    for (const term of list(row?.periods)) currency(term?.currency)
    for (const item of list(row?.topUps)) currency(item?.creditCurrency)
    const normalized = subscription(row)
    if (normalized && !unique.has(normalized.id)) unique.set(normalized.id, normalized)
  }
  const now = new Date().toISOString()
  const prior = Date.parse(stored)
  // 同毫秒连续提交时，也要让下一次比较能识别过期副本。
  const updatedAt = stored >= now && Number.isFinite(prior) ? new Date(prior + 1).toISOString() : now
  return { version: 2, subscriptions: [...unique.values()], updatedAt }
}
