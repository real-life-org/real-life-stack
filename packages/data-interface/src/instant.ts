/**
 * A point in time without loss: whole seconds since 1970 (UTC) and the
 * digits of the fraction of a second, without trailing zeros (normalised —
 * `compareInstants` relies on it). `Date.parse`
 * stops at milliseconds; an `Instant` keeps every digit, so two items one
 * nanosecond apart stay apart.
 */
export interface Instant {
  seconds: number
  fraction: string
}

const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/

/**
 * An RFC 3339 `date-time` as an instant, or null when the value is not one.
 * Checked and computed field by field: no rule relies on a date parser
 * normalising for it. A zone offset is folded into UTC.
 *
 * Profile without leap seconds: second 60 is rejected (null), with or
 * without a fraction, at any time of day. Ordering a leap second correctly
 * would need the table of leap seconds; createdAt stamps never carry one.
 */
export function instantOf(value: unknown): Instant | null {
  if (typeof value !== "string") return null
  const match = DATE_TIME_PATTERN.exec(value)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 59) return null
  const sign = match[8] === "-" ? -1 : 1
  const offsetHours = match[9] === undefined ? 0 : Number(match[9])
  const offsetMinutes = match[10] === undefined ? 0 : Number(match[10])
  if (offsetHours > 23 || offsetMinutes > 59) return null
  const local = new Date(0)
  local.setUTCFullYear(year, month - 1, day)
  local.setUTCHours(hour, minute, second, 0)
  const seconds = local.getTime() / 1000 - sign * (offsetHours * 60 + offsetMinutes) * 60
  return { seconds, fraction: withoutTrailingZeros(match[7] ?? "") }
}

/**
 * Orders two instants: negative when `a` is earlier, 0 when they are the same
 * moment. Fractions are normalised (no trailing zeros), so plain string order
 * of the digits is their numeric order — linear, no padding.
 */
export function compareInstants(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds - b.seconds
  return a.fraction < b.fraction ? -1 : a.fraction > b.fraction ? 1 : 0
}

/** One pass from the end; a `/0+$/` regex is quadratic on long digit runs. */
function withoutTrailingZeros(digits: string): string {
  let end = digits.length
  while (end > 0 && digits.charCodeAt(end - 1) === 48) end--
  return digits.slice(0, end)
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}
