import { AdulaError } from '../../index.js'

/**
 * Awaits work that must reject with an AdulaError and returns that error for status and
 * code assertions. Any other rejection is rethrown; a resolution fails the test.
 */
export async function failure(
  run: Promise<unknown> | (() => Promise<unknown>)
): Promise<AdulaError> {
  try {
    await (typeof run === 'function' ? run() : run)
  } catch (error) {
    if (error instanceof AdulaError) return error
    throw error
  }
  throw new Error('Expected an AdulaError')
}

/** A field validation refusal: 422 E_VALIDATION_ERROR with its messages. */
export type FieldFailure = {
  status: number
  code: string
  messages: { field: string; message: string; rule: string }[]
}

/**
 * Awaits work that must reject with a field validation error (VineJS E_VALIDATION_ERROR,
 * as the resource write path raises for a field) and returns it. Any other rejection is
 * rethrown; a resolution fails the test.
 */
export async function fieldFailure(
  run: Promise<unknown> | (() => Promise<unknown>)
): Promise<FieldFailure> {
  try {
    await (typeof run === 'function' ? run() : run)
  } catch (error) {
    if ((error as { code?: string })?.code === 'E_VALIDATION_ERROR') return error as FieldFailure
    throw error
  }
  throw new Error('Expected a field validation error')
}
