import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decimalDisplay,
  decimalInput,
  decimalScale,
  canonicalValue,
  emailHref,
  fieldApplies,
  foldArabic,
  foldedFilter,
  hiddenFields,
  integerDisplay,
  relatedReturn,
  toLatinDigits,
  listInput,
  listValue,
  orderedSelection,
  parseDecimal,
  phoneHref,
  relationText,
  safeUrl,
} from '../registry/ui/field_values.ts'

test('Arabic search folds hamza, taa marbuta, alef maqsura, harakat and tatweel (#114)', () => {
  assert.equal(foldArabic('إسكان'), foldArabic('اسكان'))
  assert.equal(foldArabic('إرادة'), foldArabic('اراده'))
  assert.equal(foldArabic('مستشفى'), foldArabic('مستشفي'))
  assert.equal(foldArabic('آمِنَـــة'), foldArabic('امنه'))
  assert.equal(foldArabic(' ABC  ١٢ '), 'abc 12')
  assert.equal(foldedFilter('housing', 'اسكان', ['الإسكان والتعمير']), 1)
  assert.equal(foldedFilter('health', 'اسكان', ['الصحة']), 0)
  assert.equal(foldedFilter('any', '  '), 1)
})

test('decimal entry accepts Arabic-Indic digits and the Arabic separator, padded to the scale', () => {
  assert.equal(parseDecimal('١٢٫٥', 2), '12.50')
  assert.equal(parseDecimal('۴.۵', 1), '4.5')
  assert.equal(parseDecimal('1,234.5', 2), '1234.50')
  assert.equal(parseDecimal('.5', 2), '0.50')
  assert.equal(parseDecimal('-0', 2), '0.00')
  assert.equal(parseDecimal('-3.10', 1), '-3.1')
  assert.equal(parseDecimal('7', 0), '7')
  // Trailing zeros beyond the scale are not extra precision.
  assert.equal(parseDecimal('2.500', 2), '2.50')
  assert.throws(() => parseDecimal('1.234', 2), /المنازل العشرية/)
  assert.throws(() => parseDecimal('12.5', 0), /المنازل العشرية/)
  for (const invalid of ['abc', '.', '1.2.3', '--1', '1e3'])
    assert.throws(() => parseDecimal(invalid, 2), /رقماً عشرياً/, invalid)
  assert.equal(decimalInput('9.5', 2), '9.50')
  assert.equal(decimalInput(null, 2), '')
  assert.equal(decimalScale({ key: 'rate', type: 'decimal', scale: 1, label: { ar: 'م' } }), 1)
  assert.equal(decimalScale({ key: 'rate', type: 'percent', label: { ar: 'م' } }), 2)
})

test('decimal display keeps every digit of large values and the interface language', () => {
  assert.equal(decimalDisplay('1234567890123456.55', 2, 'en'), '1,234,567,890,123,456.55')
  assert.equal(decimalDisplay('4.5', 1, 'ar'), '4.5')
  assert.match(decimalDisplay('12.5', 2, 'ar'), /^12.50$/)
  assert.equal(decimalDisplay(null, 2), '')
})

test('multi-value state is a JSON list stored in option order', () => {
  assert.deepEqual(listValue(''), [])
  assert.deepEqual(listValue('not json'), [])
  assert.deepEqual(listValue(listInput([3, 7, 3])), ['3', '7'])
  assert.equal(listInput([]), '')
  const options = [{ value: 'bank' }, { value: 'cheque' }, { value: 'cash' }]
  assert.deepEqual(orderedSelection(options, ['cash', 'bank', 'unknown']), ['bank', 'cash'])
})

test('visibleWhen compares sibling values as strings, lists and multiSelect membership', () => {
  const local = { visibleWhen: { kind: 'local' } }
  assert.equal(fieldApplies({}, {}), true)
  assert.equal(fieldApplies(local, { kind: 'local' }), true)
  assert.equal(fieldApplies(local, { kind: 'international' }), false)
  assert.equal(fieldApplies(local, {}), false)
  assert.equal(fieldApplies({ visibleWhen: { kind: ['a', 'b'] } }, { kind: 'b' }), true)
  assert.equal(fieldApplies({ visibleWhen: { active: true } }, { active: 'true' }), true)
  assert.equal(fieldApplies({ visibleWhen: { active: true } }, { active: 'false' }), false)
  assert.equal(fieldApplies({ visibleWhen: { days: 30 } }, { days: '30' }), true)
  assert.equal(fieldApplies({ visibleWhen: { note: null } }, { note: '' }), true)
  // Every condition must hold.
  assert.equal(
    fieldApplies({ visibleWhen: { kind: 'local', active: true } }, { kind: 'local', active: 'false' }),
    false
  )
  const multi = { methods: { type: 'multiSelect' } }
  const cash = { visibleWhen: { methods: 'cash' } }
  assert.equal(fieldApplies(cash, { methods: '["bank","cash"]' }, multi), true)
  assert.equal(fieldApplies(cash, { methods: '["bank"]' }, multi), false)
})

test('links are built only for safe http(s) URLs, plain addresses and phone numbers', () => {
  assert.equal(safeUrl('https://united.example/path'), 'https://united.example/path')
  assert.equal(safeUrl('HTTP://Example.com'), 'http://example.com/')
  for (const unsafe of ['javascript:alert(1)', 'data:text/html,x', '/relative', '//host', 'ftp://x', 42])
    assert.equal(safeUrl(unsafe), null, String(unsafe))
  assert.equal(emailHref('sales@united.example'), 'mailto:sales@united.example')
  assert.equal(emailHref('a@b@c'), null)
  assert.equal(emailHref('x@y.z?cc=evil@x'), null)
  assert.equal(phoneHref('+966551234567'), 'tel:+966551234567')
  assert.equal(phoneHref('٠٥٠ ١٢٣ ٤٥٦٧'), 'tel:0501234567')
  assert.equal(phoneHref('call me'), null)
})

test('visibleWhen compares canonically, as the server does', () => {
  const siblings = {
    rate: { type: 'decimal', scale: 2 },
    share: { type: 'percent' },
    days: { type: 'integer' },
    code: { type: 'string' },
    note: { type: 'text' },
  }
  // A decimal typed or stored as 12.5 matches the canonical rule value "12.50", and back.
  assert.equal(fieldApplies({ visibleWhen: { rate: '12.50' } }, { rate: '12.5' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { rate: 12.5 } }, { rate: '12.50' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { rate: '12.50' } }, { rate: '١٢٫٥' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { rate: '12.50' } }, { rate: '12.51' }, siblings), false)
  assert.equal(fieldApplies({ visibleWhen: { share: ['5.00', '10.00'] } }, { share: '10' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { days: 30 } }, { days: '030' }, siblings), true)
  // A string sibling is trimmed, as the server's validator (vine.string().trim()) stores it.
  assert.equal(fieldApplies({ visibleWhen: { code: 'A1' } }, { code: '  A1 ' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { code: 'A1' } }, { code: 'A1' }, siblings), true)
  assert.equal(fieldApplies({ visibleWhen: { code: 'A1' } }, { code: ' A2 ' }, siblings), false)
  assert.equal(canonicalValue('  A1 ', siblings.code), 'A1')
  // Text compares as typed: the server does not trim it either.
  assert.equal(fieldApplies({ visibleWhen: { note: 'A1' } }, { note: '  A1 ' }, siblings), false)
  assert.equal(fieldApplies({ visibleWhen: { note: 'A1' } }, { note: 'A1' }, siblings), true)
  assert.equal(canonicalValue('  A1 ', siblings.note), '  A1 ')
  // Whitespace only is empty.
  assert.equal(fieldApplies({ visibleWhen: { code: null } }, { code: '   ' }, siblings), true)
  // An unparsable decimal compares as its trimmed text instead of throwing.
  assert.equal(canonicalValue(' 1.2.3 ', siblings.rate), '1.2.3')
  assert.equal(canonicalValue('4.5', { type: 'decimal', scale: 1 }), '4.5')
})

test('a visibleWhen chain hides to a fixed point, like the server', () => {
  // C depends on B, B on A: hiding B hides C even though C's own condition reads B's value.
  const fields = [
    { key: 'a', type: 'enum' },
    { key: 'b', type: 'enum', visibleWhen: { a: 'yes' } },
    { key: 'c', type: 'string', visibleWhen: { b: 'on' } },
    { key: 'd', type: 'string', visibleWhen: { c: null } },
  ]
  assert.deepEqual([...hiddenFields(fields, { a: 'yes', b: 'on', c: 'x' })], ['d'])
  // b keeps its typed value 'on' while hidden; c must still hide, and d (c empty) shows.
  assert.deepEqual([...hiddenFields(fields, { a: 'no', b: 'on', c: 'x' })].sort(), ['b', 'c'])
  assert.deepEqual([...hiddenFields(fields, { a: 'no', b: 'on', c: '' })].sort(), ['b', 'c'])
})

test('visibleWhen null on a multiSelect sibling means no selection', () => {
  const siblings = { channels: { type: 'multiSelect' } }
  const none = { visibleWhen: { channels: null } }
  assert.equal(fieldApplies(none, { channels: '' }, siblings), true)
  assert.equal(fieldApplies(none, { channels: '[]' }, siblings), true)
  assert.equal(fieldApplies(none, { channels: '["mail"]' }, siblings), false)
})

test('sibling values are canonical like the server: e-mail, phone, URL and string formats', () => {
  const siblings = {
    email: { type: 'email' },
    phone: { type: 'phone' },
    site: { type: 'url' },
    contact: { type: 'string', format: 'email' },
  }
  const applies = (key, rule, raw) =>
    fieldApplies({ visibleWhen: { [key]: rule } }, { [key]: raw }, siblings)
  assert.equal(applies('email', 'sales@x.example', ' Sales@X.Example '), true)
  assert.equal(applies('contact', 'sales@x.example', 'SALES@x.example'), true)
  assert.equal(applies('phone', '+966551234567', '+966 55-123 (4567)'), true)
  assert.equal(applies('phone', '0501234567', '٠٥٠ ١٢٣ ٤٥٦٧'), true)
  assert.equal(applies('phone', '0501234567', '+0501234567'), false)
  assert.equal(applies('site', 'https://x.example', ' https://x.example '), true)
})

test('commas count only as thousands grouping', () => {
  assert.equal(toLatinDigits('1,234.5'), '1234.5')
  assert.equal(toLatinDigits('١٬٢٣٤٫٥'), '1234.5')
  assert.equal(toLatinDigits('12,345,678'), '12345678')
  assert.equal(toLatinDigits('1,5'), '1,5')
  assert.equal(parseDecimal('1,234.5', 2), '1234.50')
  for (const invalid of ['1,5', '12,34', '1,2345', ',123', '1,,234'])
    assert.throws(() => parseDecimal(invalid, 2), /رقماً عشرياً/, invalid)
})

test('a relation the reader cannot view is labelled neutrally, never by its id', () => {
  // No related row: the server withheld it (no view permission, or the target was deleted).
  assert.equal(relationText(undefined, 42), 'سجل غير متاح')
  assert.equal(relationText(undefined, 42, 'Record not available'), 'Record not available')
  assert.equal(relationText(undefined, null), '—')
  // A viewable row is named by its title, or by its first text, else (it is viewable) its id.
  assert.equal(relationText({ id: 42, _title: 'الرياض' }, 42), 'الرياض')
  assert.equal(relationText({ id: 42, _title: null }, 42), '#42')
  assert.equal(relationText({ id: 7, fullName: 'سلمى' }, 7), 'سلمى')
  assert.equal(relationText({ id: 7, version: 'x' }, 7), '#7')
})

test('a related create returns to the record the framework names, never to an address', () => {
  const fields = [
    { key: 'supplierId', type: 'belongsTo', resource: 'suppliers', related: { label: 'التقييمات' } },
    { key: 'ownerId', type: 'belongsTo', resource: 'users' },
    { key: 'notes', type: 'text' },
  ]
  const defaults = { supplierId: 5, ownerId: 7 }
  const search = (query) => `?${query}`
  assert.deepEqual(
    relatedReturn(fields, defaults, search('defaults%5BsupplierId%5D=5&return=related')),
    { resource: 'suppliers', id: 5 }
  )
  // The id is the authorized default, not the address: a refused default returns nowhere.
  assert.equal(
    relatedReturn(fields, {}, search('defaults%5BsupplierId%5D=5&return=related')),
    null
  )
  for (const rejected of [
    'defaults%5BsupplierId%5D=5&return=https%3A%2F%2Fevil.example',
    'defaults%5BsupplierId%5D=5&return=%2F%2Fevil.example',
    'defaults%5BsupplierId%5D=5&return=javascript%3Aalert(1)',
    'defaults%5BsupplierId%5D=5&return=%2Fresources%2Fsuppliers',
    'defaults%5BsupplierId%5D=5&return=related&return=%2F%2Fevil.example',
    'defaults%5BsupplierId%5D=5',
    // A link without `related`, a non-link field, or two defaults name no section.
    'defaults%5BownerId%5D=7&return=related',
    'defaults%5Bnotes%5D=5&return=related',
    'defaults%5BsupplierId%5D=5&defaults%5BownerId%5D=7&return=related',
  ])
    assert.equal(relatedReturn(fields, defaults, search(rejected)), null, rejected)
  // A target name outside the definition's identifier shape is never used as a path.
  assert.equal(
    relatedReturn(
      [{ key: 'x', type: 'belongsTo', resource: '../admin', related: { label: 'x' } }],
      { x: 1 },
      search('defaults%5Bx%5D=1&return=related')
    ),
    null
  )
})

test('an integer field with display plain shows its bare digits; others stay grouped (#112)', () => {
  const plain = { key: 'code', type: 'integer', display: 'plain', label: { ar: 'الرقم' } }
  const grouped = { key: 'beds', type: 'integer', label: { ar: 'الأسرّة' } }
  // R1: a registration number reads as written.
  assert.equal(integerDisplay(plain, 12345), '12345')
  assert.equal(integerDisplay(plain, -1234567), '-1234567')
  assert.equal(integerDisplay(plain, 0), '0')
  // R2: without the option the value keeps today's grouping with Latin digits.
  assert.equal(integerDisplay(grouped, 12345), '12,345')
  assert.equal(integerDisplay(grouped, 1234567), '1,234,567')
  assert.equal(integerDisplay(grouped, 999), '999')
  // A value that is not a number is shown as it came.
  assert.equal(integerDisplay(plain, '12345'), '12345')
})
