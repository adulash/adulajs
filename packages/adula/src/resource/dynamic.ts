import type { Actor } from '../auth/ability.js'
import { addDays, calendarDate } from '../workflows/calendar.js'
import type { Field, RecordData, Resource, Scalar } from './types.js'
import type { ResourceField } from '../admin/presentation.js'
import { fieldValue } from './values.js'

/**
 * Values decided when a record is written rather than when its definition loads (#115):
 * function and `'today'` defaults, and the relative date limits `'today'` and `'now'`.
 * Days are those of the system time zone (ResourceService option `timeZone`).
 */

/** Relative date limit and default tokens. */
export const TODAY = 'today'
export const NOW = 'now'

/** The part of a field (or of a stored field snapshot) its default depends on. */
type DefaultOf = { type: string; default?: Field['default'] }

/** Whether a default is evaluated per request: a function, or `'today'` on a date field. */
export function isDynamicDefault(field: DefaultOf) {
  return typeof field.default === 'function' || (field.type === 'date' && field.default === TODAY)
}

/** A default fixed by the definition (the column default source), or undefined. */
export function staticDefault(field: DefaultOf): Scalar | string[] | undefined {
  return field.default === undefined || isDynamicDefault(field)
    ? undefined
    : (field.default as Scalar | string[])
}

/** A field as pages receive it (ResourceField): a function default is left out. */
export function wireField(key: string, field: Field): ResourceField {
  const sent = { key, ...field } as Record<string, unknown>
  if (typeof sent.default === 'function') delete sent.default
  return sent as ResourceField
}

/** Whether a date limit is relative (resolved when the value is written). */
export function isRelativeBound(bound: unknown) {
  return bound === TODAY || bound === NOW
}

const offsets = new Map<string, Intl.DateTimeFormat>()
/** The time zone's offset from UTC at an instant, in milliseconds. */
function offset(instant: number, timeZone: string) {
  let format = offsets.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    offsets.set(timeZone, format)
  }
  const parts = Object.fromEntries(
    format.formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)])
  )
  const local = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  )
  return local - Math.floor(instant / 1000) * 1000
}

/** The UTC instant (canonical ISO) at which a calendar day starts in a time zone. */
export function dayStart(date: string, timeZone: string) {
  const midnight = Date.parse(`${date}T00:00:00.000Z`)
  let instant = midnight - offset(midnight, timeZone)
  // A second pass settles days whose offset differs from the first guess's (DST changes).
  instant = midnight - offset(instant, timeZone)
  return new Date(instant).toISOString()
}

/** The clock relative values are resolved against. */
export type Clock = { timeZone: string; now: Date }

/** The concrete limit of a date or datetime field: a static value, or a resolved token. */
export function resolveBound(field: Field, side: 'min' | 'max', clock: Clock): string | undefined {
  if (field.type !== 'date' && field.type !== 'datetime') return undefined
  const bound = field[side]
  if (bound === undefined) return undefined
  const today = calendarDate(clock.now, clock.timeZone)
  if (field.type === 'date') return bound === TODAY ? today : bound
  if (bound === NOW) return clock.now.toISOString()
  if (bound !== TODAY) return bound
  // A datetime 'today' spans the whole system day: from its start to its last millisecond.
  return side === 'min'
    ? dayStart(today, clock.timeZone)
    : new Date(Date.parse(dayStart(addDays(today, 1), clock.timeZone)) - 1).toISOString()
}

/** The value of a field's default for this actor and clock, in its stored form. */
export async function fieldDefault(field: Field, actor: Actor, clock: Clock, label: string) {
  if (field.default === undefined) return undefined
  if (!isDynamicDefault(field))
    return Array.isArray(field.default) ? [...field.default] : field.default
  const today = calendarDate(clock.now, clock.timeZone)
  if (typeof field.default !== 'function') return today
  const value = await field.default({ actor, today, timeZone: clock.timeZone })
  try {
    // Limits are checked when the record is saved, like any other value.
    return fieldValue({ ...field, min: undefined, max: undefined } as Field, value)
  } catch {
    throw new Error(`${label}: the default function returned an invalid ${field.type} value`)
  }
}

/** Declared defaults, evaluated for this create, of the stored fields the input leaves out. */
export async function missingDefaults(
  resource: Pick<Resource, 'name' | 'fields'>,
  input: RecordData,
  actor: Actor,
  clock: Clock
) {
  const defaults: RecordData = {}
  for (const [key, field] of Object.entries(resource.fields))
    if (field.default !== undefined && !(key in input))
      defaults[key] = await fieldDefault(field, actor, clock, `${resource.name}.${key}`)
  return defaults
}
