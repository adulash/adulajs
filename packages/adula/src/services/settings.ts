import type { Knex } from 'knex'
import { calendarDate } from '../workflows/calendar.js'

export class Settings {
  constructor(private db: Knex) {}
  async get<T>(key: string, scope = 'system', scopeId = '0'): Promise<T | undefined> {
    const row = await this.db('settings').where({ key, scope, scope_id: scopeId }).first('value')
    return row?.value as T | undefined
  }
  async set(key: string, value: unknown, scope = 'system', scopeId = '0') {
    await this.db('settings')
      .insert({ key, scope, scope_id: scopeId, value: JSON.stringify(value) })
      .onConflict(['key', 'scope', 'scope_id'])
      .merge(['value'])
  }
}
/** The counter token of a sequence format: one run of zeros in braces, `{0000}`. */
const COUNTER_TOKEN = /^\{0+\}$/
const TOKENS = /\{[^{}]*\}/g

/** How a sequence issues numbers: its `Field.sequenceFormat` and the year's time zone. */
export type SequenceOptions = {
  /**
   * `Field.sequenceFormat`, for example `'ORD-{YYYY}-{0000}'`.
   * @default `<key>-{000000}` (ORD-000042)
   */
  format?: string
  /**
   * IANA time zone that decides the `{YYYY}` year.
   * @default 'UTC'
   */
  timeZone?: string
  /** The instant whose year `{YYYY}` takes (tests). @default now */
  now?: Date
}

/** The format of a sequence without `sequenceFormat`: `ORD-{000000}` issues ORD-000042. */
export function defaultSequenceFormat(key: string) {
  return `${key}-{000000}`
}

/**
 * Why a `sequenceFormat` is invalid, or null. It holds exactly one counter `{0…0}` (the
 * counter padded to that many digits), no token other than `{YYYY}` and no stray brace.
 */
export function sequenceFormatProblem(format: unknown): string | null {
  if (typeof format !== 'string' || !format.trim() || format.length > 200)
    return 'sequenceFormat must be a non-empty string of at most 200 characters'
  if (/[{}]/.test(format.replace(TOKENS, ''))) return 'sequenceFormat has an unmatched brace'
  const tokens = format.match(TOKENS) ?? []
  const counters = tokens.filter((token) => COUNTER_TOKEN.test(token))
  if (counters.length !== 1) return 'sequenceFormat needs exactly one counter such as {0000}'
  if (counters[0].length - 2 > 18) return 'sequenceFormat counter has at most 18 digits'
  const unknown = tokens.find((token) => !COUNTER_TOKEN.test(token) && token !== '{YYYY}')
  if (unknown) return `sequenceFormat has an unknown token ${unknown}; use {YYYY} and {0000}`
  if (tokens.filter((token) => token === '{YYYY}').length > 1)
    return 'sequenceFormat may show {YYYY} once'
  return null
}

/** Whether a format restarts its counter every year (it shows `{YYYY}`). */
export function yearlySequence(format: string | undefined) {
  return Boolean(format?.includes('{YYYY}'))
}

/**
 * The sequences row that counts for a key: the key itself, or `<key>.<year>` for a format
 * with `{YYYY}`, whose counter restarts each year.
 */
export function sequenceCounter(key: string, format: string | undefined, year: string | number) {
  return yearlySequence(format) ? `${key}.${year}` : key
}

/** The `{YYYY}` year of an instant in a time zone. */
export function sequenceYear(options: Pick<SequenceOptions, 'timeZone' | 'now'> = {}) {
  return calendarDate(options.now ?? new Date(), options.timeZone ?? 'UTC').slice(0, 4)
}

/**
 * The number a sequence value is issued as: `ORD-000042` by default, or the field's
 * `sequenceFormat` with `{YYYY}` and the padded counter filled in.
 */
export function formatSequence(
  key: string,
  value: string | number | bigint,
  options: { format?: string; year?: string | number } = {}
) {
  const format = options.format ?? defaultSequenceFormat(key)
  return format.replace(TOKENS, (token) =>
    token === '{YYYY}'
      ? String(options.year ?? sequenceYear())
      : String(value).padStart(token.length - 2, '0')
  )
}

/**
 * Reads a number back against its format: the counter row and the counter it carries, or
 * null when the value does not have the format (an imported `OLD-17`) or its counter has
 * more than 15 digits (kept as text without moving the counter).
 */
export function parseSequence(key: string, format: string | undefined, value: string) {
  const pattern = format ?? defaultSequenceFormat(key)
  const source = pattern
    .split(/(\{[^{}]*\})/)
    .map((part) => {
      if (part === '{YYYY}') return '(?<year>\\d{4})'
      // At most 15 digits: an external number never pushes the counter near bigint's limit.
      if (COUNTER_TOKEN.test(part))
        return `(?<counter>\\d{${part.length - 2},${Math.max(part.length - 2, 15)}})`
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  const groups = new RegExp(`^${source}$`).exec(value)?.groups
  if (!groups) return null
  return {
    counter: sequenceCounter(key, pattern, groups.year ?? ''),
    value: BigInt(groups.counter),
  }
}

/**
 * Issues the next number of a sequence inside the write transaction. The counter row is
 * locked until the transaction ends, so concurrent writers get consecutive numbers.
 */
export async function sequence(trx: Knex.Transaction, key: string, options: SequenceOptions = {}) {
  const year = sequenceYear(options)
  const result = await trx.raw(
    'INSERT INTO sequences (key,value) VALUES (?,1) ON CONFLICT (key) DO UPDATE SET value=sequences.value+1 RETURNING value',
    [sequenceCounter(key, options.format, year)]
  )
  return formatSequence(key, result.rows[0].value, { format: options.format, year })
}

/**
 * Moves a counter to at least `value` (never back), so a kept number of this sequence's
 * own format, such as an imported ORD-2026-0007, is never issued again.
 */
export async function advanceSequence(trx: Knex.Transaction, counter: string, value: bigint) {
  await trx.raw(
    'INSERT INTO sequences (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=GREATEST(sequences.value, EXCLUDED.value)',
    [counter, value.toString()]
  )
}
/**
 * The page a notification leads to where the reader acts on it. `assignment` opens the
 * task in "my tasks"; the others open their administration or account page.
 */
export type NotificationLinkKind =
  'assignment' | 'import' | 'webhook' | 'delegations' | 'backups' | 'setup'
export type NotificationLink = { kind: NotificationLinkKind; id?: number }
/**
 * The record a notification is about; opening the notification opens the record. A link,
 * when given, is opened instead and the record stays as the fallback (a closed task).
 */
export type NotificationTarget = { resource: string; recordId: number; link?: NotificationLink }
/** Where a new notification leads: a record (with an optional page first) or a page alone. */
export type NotificationDestination = NotificationTarget | { link: NotificationLink }

const linkKinds = new Set<string>([
  'assignment',
  'import',
  'webhook',
  'delegations',
  'backups',
  'setup',
])

export function targetColumns(target?: NotificationDestination | null) {
  if (!target) return {}
  const columns: Record<string, string | number> = {}
  if ('resource' in target) {
    if (!/^[a-z][a-z0-9_]*$/.test(target.resource) || !Number.isSafeInteger(target.recordId))
      throw new Error('Invalid notification target')
    columns.resource = target.resource
    columns.record_id = target.recordId
  }
  if (target.link) {
    const { kind, id } = target.link
    if (!linkKinds.has(kind) || (id !== undefined && (!Number.isSafeInteger(id) || id <= 0)))
      throw new Error('Invalid notification link')
    columns.link_kind = kind
    if (id !== undefined) columns.link_id = id
  }
  return columns
}

export async function notify(
  db: Knex,
  userId: number,
  title: string,
  body: string,
  target?: NotificationDestination | null
) {
  await db('notifications').insert({ user_id: userId, title, body, ...targetColumns(target) })
}
