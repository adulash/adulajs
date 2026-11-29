// Compares two public API reports of adula (packages/adula/api/adula-api.json). Removing or
// changing an export is breaking; adding one is not. Shared by check:api and the release guard.
//
// Types are compared in a canonical form: TypeScript prints union members and object members
// in the order it first met them, so the same type can print differently between builds.
// Union members, intersection members and object members are sorted before comparing.

const OPEN = { '{': '}', '(': ')', '[': ']', '<': '>' }

/** Splits `text` at every top-level `separator`, outside brackets and string literals. */
function splitTop(text, separator) {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') quote = char
    else if (char === '>' && text[i - 1] === '=') continue
    else if (char in OPEN) depth++
    else if (Object.values(OPEN).includes(char)) depth--
    else if (depth === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i))
      start = i + separator.length
      i += separator.length - 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter((part) => part !== '')
}

/** `name?: type` with the type made canonical; anything without a top-level colon as a type. */
function member(text) {
  const [name, ...rest] = splitTop(text, ':')
  return rest.length ? `${name}: ${canonical(rest.join(': '))}` : canonical(text)
}

/** Index of the bracket that closes the one opened at `open`. */
function closing(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = null
    } else if (char === '"' || char === "'" || char === '`') quote = char
    else if (char === '>' && text[i - 1] === '=') continue
    else if (char in OPEN) depth++
    else if (Object.values(OPEN).includes(char) && --depth === 0) return i
  }
  return text.length - 1
}

/** A type string in canonical form, so that only real differences remain. */
export function canonical(type) {
  const text = type.trim()
  const union = splitTop(text, '|')
  if (union.length > 1) return union.map(canonical).sort().join(' | ')
  const intersection = splitTop(text, '&')
  if (intersection.length > 1) return intersection.map(canonical).sort().join(' & ')
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'" || char === '`') {
      let end = i + 1
      while (end < text.length && text[end] !== char) end += text[end] === '\\' ? 2 : 1
      out += text.slice(i, end + 1)
      i = end
    } else if (char in OPEN) {
      const end = closing(text, i)
      const inner = text.slice(i + 1, end)
      out +=
        char === '{'
          ? `{ ${splitTop(inner, ';').map(member).sort().map((m) => `${m};`).join(' ')} }`.replace('{  }', '{}')
          : `${char}${splitTop(inner, ',').map(member).join(', ')}${OPEN[char]}`
      i = end
    } else out += char
  }
  return out
}

export function compare(previous, current) {
  const breaking = []
  const added = []
  for (const [entry, exports] of Object.entries(previous)) {
    for (const [name, value] of Object.entries(exports)) {
      const next = current[entry]?.[name]
      if (!next) breaking.push(`${entry} ${name}: removed`)
      else if (canonical(next.type) !== canonical(value.type) || next.kind !== value.kind)
        breaking.push(`${entry} ${name}: changed`)
    }
  }
  for (const [entry, exports] of Object.entries(current))
    for (const name of Object.keys(exports)) if (!previous[entry]?.[name]) added.push(`${entry} ${name}`)
  return { breaking, added }
}
