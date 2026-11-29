import { errors as vineErrors } from '@vinejs/vine'
import {
  currentLanguage,
  localizeText,
  messageKeyOf,
  translate,
  type MessageParams,
} from '../languages/catalog.js'

/**
 * A refusal the caller can act on. The message is Arabic text from the catalog
 * (src/languages/ar.ts); inside a request running in another language (see
 * runWithLanguage) it is translated when that language translates the text, so a
 * response, flash or MCP answer built from `message` is already localized.
 */
export class AdulaError extends Error {
  /** The catalog key of the Arabic message, when the catalog defines it. */
  readonly messageKey?: string

  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(localizeText(message))
    this.messageKey = messageKeyOf(message)
  }
}

/*
 * Named constructors for errors that recur across the resource service. Each keeps the
 * exact status, code and message of the sites it replaced; clients and tests rely on them.
 */

/** 403 E_FORBIDDEN: the actor may not perform the action. */
export function forbiddenAction() {
  return new AdulaError(403, 'E_FORBIDDEN', 'ليس لديك صلاحية لهذا الإجراء')
}

/** 404 E_NOT_FOUND: a record (by default) or another target outside the actor's reach. */
export function notFound(message = 'السجل غير موجود') {
  return new AdulaError(404, 'E_NOT_FOUND', message)
}

/** 403 E_FIELD_FORBIDDEN: a field the actor may not read, query or write. */
export function forbiddenField(message: string) {
  return new AdulaError(403, 'E_FIELD_FORBIDDEN', message)
}

/** 422 E_FILTER: an unsupported or invalid filter. */
export function invalidFilter(message: string) {
  return new AdulaError(422, 'E_FILTER', message)
}

/** 403 E_SEARCH: full-text search is not available to the actor. */
export function searchUnavailable() {
  return new AdulaError(403, 'E_SEARCH', 'Search is unavailable')
}

/** 422 E_CURSOR: a malformed or mismatched pagination cursor. */
export function invalidCursor() {
  return new AdulaError(422, 'E_CURSOR', 'Invalid cursor')
}

/** 409 E_DOCUMENT_LOCKED: a submitted or cancelled document cannot change this way. */
export function documentLocked(message = 'Only draft documents can be edited') {
  return new AdulaError(409, 'E_DOCUMENT_LOCKED', message)
}

/** 409 E_DOCUMENT_STATE: the document is not in a state that allows the transition. */
export function invalidDocumentState(message: string) {
  return new AdulaError(409, 'E_DOCUMENT_STATE', message)
}

/** 422 E_REQUIRED: a required field has no value. */
export function requiredField(key: string) {
  return new AdulaError(422, 'E_REQUIRED', `Required field: ${key}`)
}

/** 422 E_ACTOR: a system write without the author it needs. */
export function missingActor(message: string) {
  return new AdulaError(422, 'E_ACTOR', message)
}

/** 422 E_INLINE: malformed inline rows. */
export function invalidInline(message: string) {
  return new AdulaError(422, 'E_INLINE', message)
}

/** 422 E_INLINE_SCOPE: inline rows and their parent must share one organization unit. */
export function inlineScope(message: string) {
  return new AdulaError(422, 'E_INLINE_SCOPE', message)
}

/**
 * 422 E_VALIDATION_ERROR on one field, shaped like the derived validator's errors
 * (`errors: [{ field, message, rule }]`), so forms show it under the field. `rule` names
 * the catalog message `validation.<rule>`.
 */
export function fieldError(field: string, rule: string, params: MessageParams = {}) {
  return new vineErrors.E_VALIDATION_ERROR([
    { field, rule, message: translate(`validation.${rule}`, currentLanguage(), params) },
  ])
}

/**
 * A link the write may not make: the linked record is missing, deleted or outside what the
 * actor may view. A 422 naming the field, like any other field error (#130).
 */
export function invalidReference(field: string) {
  return fieldError(field, 'reference')
}
