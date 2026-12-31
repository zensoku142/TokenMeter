type CompactOptions = {
  fractionDigits?: string | number | null
  keepTrailingZeros?: boolean
  style?: string
  compact?: boolean
}

export function supportsLocalizedCompactTokenUnits(locale: string) {
  return /^(?:ko|ja|zh)(?:[-_]|$)/i.test(locale)
}

export function effectiveCompactTokenUnits(units: string, locale: string) {
  return units === 'localized' && supportsLocalizedCompactTokenUnits(locale) ? 'localized' : 'western'
}

export function compactTokenUnitThreshold(units: string, locale: string) {
  return effectiveCompactTokenUnits(units, locale) === 'western' ? 1000 : 10000
}

function suffixes(locale: string) {
  const tag = locale.toLowerCase().replaceAll('_', '-')
  if (tag.startsWith('ko')) return '만억'
  if (tag.startsWith('ja')) return '万億'
  return tag.startsWith('zh-hans') || /-(cn|sg|my)(-|$)/.test(tag) ? '万亿' : '萬億'
}

function decimals(value: CompactOptions['fractionDigits']) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return
  return Math.min(4, Math.max(0, Math.round(Number(value))))
}

// 仅在能缩写时返回内容，在阈值以下由调用方保留其原有数字或币种格式。
function abbreviated(amount: number, units: string, locale: string, options: CompactOptions) {
  const base = compactTokenUnitThreshold(units, locale)
  if (!(Math.abs(amount) >= base)) return
  const fixed = decimals(options.fractionDigits)

  // 按最终显示值决定进位。999.96K 应显示为 1M，不能先把金额当整数 Token 舍入。
  const marks = base === 1000 ? 'KMB' : suffixes(locale)
  for (let n = 1; n <= marks.length; n++) {
    const scaled = amount / base ** n
    if (n < marks.length && Math.abs(scaled) >= base) continue
    const tray = options.style === 'tray' && base === 1000
    const precise = base === 10000 ? Math.abs(scaled) < 10 : tray && n === 3
    const text = scaled.toFixed(fixed ?? (precise ? 2 : 1))
    if (n < marks.length && Math.abs(Number(text)) >= base) continue
    const number = tray || options.keepTrailingZeros ? text : text.replace(/\.?0+$/, '')
    return number + marks[n - 1]
  }
}

export function formatCompactValue(value: number, units = 'western', locale = 'en', options: CompactOptions = {}) {
  const amount = Number(value || 0)
  const short = abbreviated(amount, units, locale, options)
  if (short != null) return short
  const fixed = decimals(options.fractionDigits)
  return fixed == null ? String(amount) : amount.toFixed(fixed)
}

export function formatCompactTokens(value: number, units?: string, locale?: string, options?: CompactOptions) {
  return formatCompactValue(Math.round(Number(value || 0)), units, locale, options)
}

// 保持已有币种顺序和离线换算基准，配置只影响当前窗口，不能改写原始美元费用。
const defaults: Record<string, [string, number]> = {
  USD: ['$', 1], AUD: ['A$', 1.44], BRL: ['R$', 5.51], CAD: ['CA$', 1.41], CHF: ['CHF ', 0.82],
  CNY: ['¥', 6.8], EUR: ['€', 0.89], GBP: ['£', 0.74], HKD: ['HK$', 7.8], INR: ['₹', 93.62],
  JPY: ['JP¥', 158], KRW: ['₩', 1380], SGD: ['S$', 1.28], TRY: ['₺', 51.03], TWD: ['NT$', 31.5],
}
export const CURRENCY_RATES = Object.fromEntries(Object.entries(defaults).map(([code, [symbol, rate]]) =>
  [code, { code, symbol, rate, fractionDigits: code === 'JPY' || code === 'KRW' ? 0 : 2 }] as const))

export function normalizeCurrency(value: string, fallback = 'USD') {
  for (const name of [value, fallback]) {
    const code = String(name || '').trim().toUpperCase()
    if (Object.hasOwn(defaults, code)) return code
  }
  return 'USD'
}

const rates = new Map<string, number>()
export function configureRates(values: Record<string, number> = {}) {
  rates.clear()
  for (const code of Object.keys(defaults)) {
    const rate = Number(values?.[code])
    if (Number.isFinite(rate) && rate > 0) rates.set(code, rate)
  }
}

export function convertUsd(value: number, currency = 'USD') {
  const code = normalizeCurrency(currency)
  return Number((Number(value || 0) * (rates.get(code) ?? defaults[code][1])).toFixed(6))
}

const formats = new Map<number, Intl.NumberFormat>()
export function formatCurrencyAmount(amount: number, currency = 'USD', digits?: number) {
  const { symbol, fractionDigits } = CURRENCY_RATES[normalizeCurrency(currency)]
  if (!Number.isFinite(amount)) return symbol + amount
  const places = digits ?? fractionDigits
  let format = formats.get(places)
  if (!format) {
    format = new Intl.NumberFormat('en-US', { maximumFractionDigits: places, minimumFractionDigits: places })
    formats.set(places, format)
  }
  return symbol + format.format(amount || 0)
}

export function formatCurrencyFromUsd(value: number, currency = 'USD') {
  return formatCurrencyAmount(convertUsd(value, currency), currency)
}

export function formatCompactCurrencyFromUsd(value: number, currency = 'USD', units = 'western', locale = 'en',
  options: CompactOptions = {}) {
  const amount = convertUsd(value, currency)
  const digits = decimals(options.fractionDigits)
  if (Number.isFinite(amount) && options.compact !== false) {
    const short = abbreviated(amount, units, locale, {
      fractionDigits: digits,
      keepTrailingZeros: digits !== undefined || options.keepTrailingZeros === true,
    })
    if (short != null) return CURRENCY_RATES[normalizeCurrency(currency)].symbol + short
  }
  return formatCurrencyAmount(amount, currency, digits)
}
