import type { Knex } from 'knex'
import type { ResourceRegistry } from '../resource/registry.js'
import { AdulaError } from '../admin/errors.js'
import {
  formatSequence,
  sequenceCounter,
  sequenceYear,
  yearlySequence,
} from '../services/settings.js'
import { assertTimeZone } from '../workflows/calendar.js'
import { logActivity } from './activity.js'

export type SequenceRow = {
  /** The counter: the sequence key, or `<key>.<year>` for a format with `{YYYY}` (#136). */
  key: string
  /** The last issued value (0 before the first number); digits, since the column is bigint. */
  value: string
  /** The number the next record receives, formatted exactly like `sequence()`. */
  next: string
  /** Registered resource fields numbered by this sequence. */
  fields: { resource: string; field: string; label: string }[]
}

type DeclaredField = {
  key: string
  format: string | undefined
  resource: string
  field: string
  label: string
}

const RESOURCE = 'core.sequences'
const KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/

function sequenceKey(value: unknown) {
  if (typeof value !== 'string' || !KEY.test(value))
    throw new AdulaError(404, 'E_SEQUENCE_NOT_FOUND', 'التسلسل غير موجود')
  return value
}
function nextValue(value: unknown) {
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !/^\d{1,18}$/.test(text.trim()) || BigInt(text.trim()) < 1n)
    throw new AdulaError(422, 'E_SEQUENCE_VALUE', 'الرقم التالي يجب أن يكون عدداً صحيحاً موجباً')
  return BigInt(text.trim())
}

/**
 * Administration of document numbering (sequences table). A sequence can only move forward:
 * moving it back would issue numbers that records already carry. The key and its format are
 * fixed by the resource field (`sequence: 'ORD'` issues ORD-000001, `sequenceFormat` another
 * pattern), so only the next value changes. A format with `{YYYY}` counts each year in its
 * own row, `<key>.<year>`; the current year's row is listed before it issues a number.
 * Changes are audited as core.sequences with record id 0 and the key in the changes.
 */
export class SequencesAdmin {
  private timeZone: string
  private now: () => Date

  /** `timeZone` decides the current `{YYYY}` year, as ResourceService's option does. */
  constructor(
    private db: Knex,
    private registry?: ResourceRegistry,
    options: { timeZone?: string; now?: () => Date } = {}
  ) {
    this.timeZone = assertTimeZone(options.timeZone ?? 'UTC')
    this.now = options.now ?? (() => new Date())
  }

  private fields(): DeclaredField[] {
    return (this.registry?.all() ?? []).flatMap((resource) =>
      Object.entries(resource.fields).flatMap(([field, definition]) =>
        definition.sequence
          ? [
              {
                key: definition.sequence,
                format: definition.sequenceFormat,
                resource: resource.name,
                field,
                label: definition.label.ar,
              },
            ]
          : []
      )
    )
  }

  private year() {
    return sequenceYear({ timeZone: this.timeZone, now: this.now() })
  }

  /** The declared sequence a counter row belongs to, with the year it counts. */
  private owner(counter: string, fields: DeclaredField[]) {
    for (const field of fields) {
      if (!yearlySequence(field.format) && counter === field.key)
        return { key: field.key, format: field.format, year: undefined }
      const year = counter.startsWith(`${field.key}.`) ? counter.slice(field.key.length + 1) : ''
      if (yearlySequence(field.format) && /^\d{4}$/.test(year))
        return { key: field.key, format: field.format, year }
    }
    return undefined
  }

  /** Stored sequences and those declared by registered fields that have not issued a number yet. */
  async list(): Promise<SequenceRow[]> {
    const rows = await this.db('sequences').select('key', 'value')
    const values = new Map(rows.map((row) => [String(row.key), BigInt(row.value)]))
    const fields = this.fields()
    const year = this.year()
    for (const field of fields) {
      const counter = sequenceCounter(field.key, field.format, year)
      if (!values.has(counter)) values.set(counter, 0n)
    }
    return [...values.keys()].sort().map((key) => this.toRow(key, values.get(key)!, fields))
  }

  /** Sets the value the next record receives; it must be ahead of the last issued value. */
  async setNext(actorId: number, key: unknown, next: unknown): Promise<SequenceRow> {
    const name = sequenceKey(key)
    const target = nextValue(next)
    const fields = this.fields()
    return this.db.transaction(async (trx) => {
      let row = await trx('sequences').where('key', name).forUpdate().first('value')
      if (!row) {
        if (!this.owner(name, fields))
          throw new AdulaError(404, 'E_SEQUENCE_NOT_FOUND', 'التسلسل غير موجود')
        await trx('sequences').insert({ key: name, value: 0 }).onConflict('key').ignore()
        row = await trx('sequences').where('key', name).forUpdate().first('value')
      }
      const current = BigInt(row.value)
      if (target <= current)
        throw new AdulaError(
          422,
          'E_SEQUENCE_BACKWARD',
          `لا يمكن إرجاع الترقيم: آخر رقم صدر هو ${this.format(name, current, fields)}، والرجوع يكرر أرقاماً تحملها سجلات قائمة. اختر رقماً أكبر من ${current}.`
        )
      if (target === current + 1n) return this.toRow(name, current, fields)
      await trx('sequences')
        .where('key', name)
        .update({ value: (target - 1n).toString() })
      await logActivity(trx, {
        resource: RESOURCE,
        recordId: 0,
        actorId,
        action: 'adjust',
        changes: {
          key: name,
          from: this.format(name, current + 1n, fields),
          to: this.format(name, target, fields),
        },
      })
      return this.toRow(name, target - 1n, fields)
    })
  }

  /** A counter value as its sequence issues it; a counter no field declares uses the default. */
  private format(counter: string, value: bigint, fields: DeclaredField[]) {
    const owner = this.owner(counter, fields)
    return owner
      ? formatSequence(owner.key, value, { format: owner.format, year: owner.year })
      : formatSequence(counter, value)
  }

  private toRow(key: string, value: bigint, fields: DeclaredField[]): SequenceRow {
    const owner = this.owner(key, fields)
    return {
      key,
      value: value.toString(),
      next: this.format(key, value + 1n, fields),
      fields: fields
        .filter((field) => field.key === owner?.key)
        .map(({ resource, field, label }) => ({ resource, field, label })),
    }
  }
}
