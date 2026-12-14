import { useEffect, useId, useRef, useState, type ComponentProps } from 'react'
import { useHttp } from '@inertiajs/react'
import axios from 'axios'
import { format } from 'date-fns'
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Check,
  ChevronsUpDown,
  Paperclip,
  Plus,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react'
import type { CalendarSystem, ResourceEditor, ResourceField as Field } from 'adula'
import { Badge } from '~/components/ui/badge'
import { UserAvatar } from '~/components/ui/user-avatar'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { Calendar } from '~/components/ui/calendar'
import { HijriCalendar } from '~/components/ui/hijri-calendar'
import { calendarInput, calendarIso } from '~/components/ui/calendar_date'
import { useUiPreferences } from '~/components/ui/ui-preferences'
import { useMessages } from '~/components/ui/messages'
import { AttachmentPreviewButton } from '~/components/ui/attachment-preview'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '~/components/ui/command'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '~/components/ui/popover'
import { Switch } from '~/components/ui/switch'
import { Textarea } from '~/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import {
  decimalScale,
  foldedFilter,
  hiddenFields,
  listInput,
  listValue,
  orderedSelection,
  parseDecimal,
} from '~/components/ui/field_values'
import {
  CURRENCY_LABEL,
  PERCENT_LABEL,
  fieldOptions,
  fileSize,
  inputValue,
  isAttachment,
  moneyDisplay,
  moneyInput,
  parseMoney,
  toLatinDigits,
  type AttachmentValue,
  type Option,
} from '~/components/ui/resource-value'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'

export type RelationSource = { url: string; searchable: boolean }
export type InlineDefinition = ResourceEditor['inline'][string]
export type InlineRow = {
  key: string
  id?: number
  version?: number
  values: Record<string, string>
  deleted?: boolean
  dirty?: boolean
}
export type FieldProps = {
  field: Field
  id: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  error?: string
  options?: Option[]
  relation?: RelationSource
  attachment?: AttachmentValue | null
  /** The stored files of a multiple attachment field, in order (ADR 047). */
  attachments?: AttachmentValue[]
  /** Resource name; attachment uploads are claimed against it. */
  resource?: string
  /** Accessible name when the visible label lives elsewhere, e.g. inline rows. */
  label?: string
  /**
   * The record's stored value in the control's format (date and datetime fields). It stays
   * selectable outside `min`/`max`: the server keeps an unchanged value valid (#115).
   */
  stored?: string
}
/** Above this many choices a select offers a search box that folds Arabic letters (#114). */
export const SEARCHABLE_OPTIONS = 8

type ResourceSelectProps = Pick<
  ComponentProps<typeof SelectTrigger>,
  'id' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
> & {
  value: string
  onChange: (value: string) => void
  options: Option[]
  placeholder?: string
  required?: boolean
  disabled?: boolean
  /** Trigger size and width; forms keep the default, toolbars pass a compact size. */
  className?: string
}

export function ResourceSelect(props: ResourceSelectProps) {
  const {
    value,
    onChange,
    options,
    placeholder,
    required,
    disabled,
    className = 'h-10 w-full',
    ...trigger
  } = props
  const { t } = useMessages()
  const empty = placeholder ?? t('اختر قيمة')
  const choices = options.filter((option) => String(option.value) !== '')
  if (choices.length > SEARCHABLE_OPTIONS) return <SearchableSelect {...props} options={choices} />
  // Encode values so an empty selection cannot collide with a business lookup key.
  return (
    <Select
      value={`value:${value}`}
      onValueChange={(next) => onChange(next.slice(6))}
      required={required}
      disabled={disabled}
    >
      <SelectTrigger
        {...trigger}
        className={className}
        aria-required={required}
        // Radix prevents the pointer's focus; without it, text typed next lands in the previous field.
        onPointerDown={(event) => event.currentTarget.focus()}
      >
        <SelectValue placeholder={empty} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="value:">{empty}</SelectItem>
        {choices.map((option) => (
          <SelectItem key={option.value} value={`value:${option.value}`}>
            {/* A code such as 12-3-ABC keeps its own order inside an RTL list (#113). */}
            <span dir="auto">{option.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** A long list of choices: a combobox whose filter folds Arabic letter variants (#114). */
function SearchableSelect({
  value,
  onChange,
  options,
  placeholder,
  required,
  disabled,
  className = 'h-10 w-full',
  ...trigger
}: ResourceSelectProps) {
  const { t } = useMessages()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const empty = placeholder ?? t('اختر قيمة')
  const current = options.find((option) => String(option.value) === value)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) return
        // Reopened during its closing animation, the popover keeps its content: it neither
        // focuses the search box again nor clears the last search, so do both on every open.
        setSearch('')
        requestAnimationFrame(() => input.current?.focus())
      }}
    >
      <PopoverTrigger asChild>
        <Button
          {...trigger}
          type="button"
          role="combobox"
          variant="outline"
          aria-expanded={open}
          aria-controls={listId}
          aria-required={required}
          disabled={disabled}
          className={`justify-between font-normal ${current ? '' : 'text-muted-foreground'} ${className}`}
        >
          <span className="truncate" dir="auto">
            {current?.label ?? empty}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-56 p-0" align="start">
        <Command filter={foldedFilter}>
          <CommandInput
            ref={input}
            value={search}
            onValueChange={setSearch}
            placeholder={t('تصفية الخيارات')}
            aria-label={t('تصفية الخيارات')}
            dir="auto"
          />
          <CommandList id={listId}>
            <CommandEmpty>{t('لا توجد خيارات مطابقة')}</CommandEmpty>
            <CommandGroup>
              {value && !required && (
                <CommandItem
                  value="__none__"
                  keywords={[empty]}
                  onSelect={() => {
                    onChange('')
                    setOpen(false)
                  }}
                >
                  <X />
                  {empty}
                </CommandItem>
              )}
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={`value:${option.value}`}
                  keywords={[option.label]}
                  onSelect={() => {
                    onChange(String(option.value))
                    setOpen(false)
                  }}
                >
                  <Check
                    className={String(option.value) === value ? 'opacity-100' : 'opacity-0'}
                  />
                  <span dir="auto">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export function ResourceField(props: FieldProps) {
  const { field, id, error } = props
  const { label } = useMessages()
  return (
    <div
      className={`min-w-0 space-y-2 ${['text', 'json', 'manyToMany'].includes(field.type) ? 'md:col-span-2' : ''}`}
    >
      {/* The marker stays outside the label so the field's accessible name is the label alone. */}
      <div className="flex items-center gap-1">
        <Label id={`${id}-label`} htmlFor={id}>
          {label(field.label)}
        </Label>
        {field.required && (
          <span className="text-destructive" aria-hidden="true">
            *
          </span>
        )}
      </div>
      <FieldControl {...props} />
      {error && (
        <p role="alert" id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function FieldControl(props: FieldProps) {
  const { field, id, value, onChange, disabled, error, label } = props
  const { t, locale } = useMessages()
  const shared = {
    id,
    disabled,
    'required': field.required,
    'aria-label': label,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  }
  switch (field.type) {
    case 'belongsTo':
    case 'user':
    case 'orgUnit':
      return <RelationCombobox {...props} />
    case 'manyToMany':
      return <RelationMultiPicker {...props} />
    case 'multiSelect':
      return <MultiSelectControl {...props} />
    case 'enum':
      return (
        <ResourceSelect
          {...shared}
          value={value}
          onChange={onChange}
          options={props.options ?? fieldOptions(field, locale)}
        />
      )
    case 'decimal':
    case 'percent':
      return <DecimalControl {...props} />
    case 'email':
    case 'phone':
    case 'url':
    case 'string': {
      // A string with `format` uses the same control as the dedicated type.
      const kind = field.type === 'string' ? field.format : field.type
      if (!kind) break
      return (
        <Input
          {...shared}
          type={kind === 'phone' ? 'tel' : kind}
          inputMode={kind === 'phone' ? 'tel' : kind}
          autoComplete={kind === 'url' ? 'url' : kind === 'email' ? 'email' : 'tel'}
          dir="ltr"
          spellCheck={false}
          placeholder={
            kind === 'url' ? 'https://' : kind === 'email' ? 'name@example.com' : '+966 5x xxx xxxx'
          }
          className="h-10 text-start"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )
    }
    case 'lookup':
      return (
        <ResourceSelect
          {...shared}
          value={value}
          onChange={onChange}
          options={props.options ?? []}
        />
      )
    case 'boolean':
      return (
        <div className="flex h-10 items-center gap-3">
          <Switch
            {...shared}
            required={undefined}
            checked={value === 'true'}
            onCheckedChange={(checked) => onChange(checked ? 'true' : 'false')}
          />
          <span className="text-sm text-muted-foreground">
            {value === 'true' ? t('نعم') : t('لا')}
          </span>
        </div>
      )
    case 'attachment':
      return field.multiple ? (
        <MultipleAttachmentControl {...props} />
      ) : (
        <AttachmentControl {...props} />
      )
    case 'text':
      return (
        <Textarea
          {...shared}
          dir="auto"
          rows={4}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )
    case 'json':
      return <JsonControl {...props} />
    case 'money':
      return <MoneyControl {...props} />
    case 'date':
      return <DateControl {...props} />
    case 'datetime':
      return <DatetimeControl {...props} />
    case 'integer':
      return (
        <Input
          {...shared}
          type="number"
          step={1}
          inputMode="numeric"
          dir="ltr"
          // One side for every number: integers align like decimal and money (#113).
          className="h-10 text-end tabular-nums"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )
  }
  return (
    <Input
      {...shared}
      type="text"
      // A Latin code such as 12-3-ABC keeps its order in an RTL form (#113).
      dir="auto"
      className="h-10"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

function MoneyControl({ id, value, onChange, disabled, error, field, label }: FieldProps) {
  const { t } = useMessages()
  let preview = ''
  try {
    if (value) preview = moneyDisplay(parseMoney(value))
  } catch {
    preview = ''
  }
  return (
    <div className="space-y-1">
      {/* LTR like the input, so the suffix and its padding share one physical side. */}
      <div className="relative" dir="ltr">
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          dir="ltr"
          placeholder="0.00"
          className="h-10 pe-16 text-end tabular-nums"
          value={value}
          disabled={disabled}
          required={field.required}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            try {
              if (value) onChange(moneyInput(parseMoney(value)))
            } catch {
              // Keep the typed text so the submit error can point at it.
            }
          }}
        />
        <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-xs text-muted-foreground">
          {t(CURRENCY_LABEL)}
        </span>
      </div>
      {preview && (
        <p className="text-xs text-muted-foreground" dir="ltr">
          {preview} {t(CURRENCY_LABEL)}
        </p>
      )}
    </div>
  )
}

/**
 * Decimal and percent entry: Arabic-Indic digits and the Arabic decimal separator are
 * accepted and normalized to the field's scale on blur; percent shows the ٪ suffix.
 */
function DecimalControl({ id, value, onChange, disabled, error, field, label }: FieldProps) {
  const { t } = useMessages()
  const scale = decimalScale(field)
  const percent = field.type === 'percent'
  const hint = `${id}-hint`
  return (
    <div className="space-y-1">
      {/* LTR like the input, so the suffix and its padding share one physical side. */}
      <div className="relative" dir="ltr">
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          dir="ltr"
          placeholder={scale ? `0.${'0'.repeat(scale)}` : '0'}
          className={`h-10 text-end tabular-nums ${percent ? 'pe-9' : ''}`}
          value={value}
          disabled={disabled}
          required={field.required}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error ${hint}` : hint}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => {
            try {
              if (value) onChange(parseDecimal(value, scale))
            } catch {
              // Keep the typed text so the submit error can point at it.
            }
          }}
        />
        {percent && (
          <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-sm text-muted-foreground">
            {t(PERCENT_LABEL)}
          </span>
        )}
      </div>
      <p id={hint} className="text-xs text-muted-foreground">
        {scale
          ? t('المنازل العشرية: {scale} على الأكثر', { scale })
          : t('عدد صحيح بلا منازل عشرية')}
      </p>
    </div>
  )
}

/** Every option as a checkbox in definition order; the value is stored in that order. */
function MultiSelectControl({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  options,
}: FieldProps) {
  const { t, label: localized, locale } = useMessages()
  const choices = options ?? fieldOptions(field, locale)
  const selected = listValue(value)
  const toggle = (option: string, checked: boolean) => {
    const next = checked ? [...selected, option] : selected.filter((entry) => entry !== option)
    onChange(listInput(orderedSelection(choices, next)))
  }
  const described = [error ? `${id}-error` : '', field.required ? `${id}-required` : '']
    .filter(Boolean)
    .join(' ')
  return (
    <div
      id={id}
      role="group"
      // Named by the visible field label (ResourceField); inline rows pass their own name.
      aria-labelledby={label ? undefined : `${id}-label`}
      aria-label={label ?? localized(field.label)}
      aria-invalid={error ? true : undefined}
      aria-describedby={described || undefined}
      className="flex min-h-10 flex-wrap items-center gap-x-5 gap-y-2 rounded-md border px-3 py-2"
    >
      {field.required && (
        <span id={`${id}-required`} className="sr-only">
          {t('مطلوب')}
        </span>
      )}
      {choices.map((option) => {
        const optionId = `${id}-${option.value}`
        return (
          <div key={option.value} className="flex items-center gap-2">
            <Checkbox
              id={optionId}
              checked={selected.includes(option.value)}
              disabled={disabled}
              onCheckedChange={(checked) => toggle(option.value, checked === true)}
            />
            <Label htmlFor={optionId} className="font-normal">
              {option.label}
            </Label>
          </div>
        )
      })}
    </div>
  )
}

/** A date limit of a date or datetime field as the viewer's calendar day (YYYY-MM-DD). */
function dayBound(field: Field, side: 'min' | 'max') {
  const bound = (field as { min?: unknown; max?: unknown })[side]
  if (typeof bound !== 'string' || !bound) return undefined
  return field.type === 'datetime' ? inputValue(field, bound).slice(0, 10) : bound.slice(0, 10)
}

/**
 * A datetime limit in the `datetime-local` input's own local format. A stored value beyond
 * it drops the limit, so the record's own value stays valid in the browser.
 */
function timeBound(field: Field, side: 'min' | 'max', stored?: string) {
  const bound = (field as { min?: unknown; max?: unknown })[side]
  if (typeof bound !== 'string' || !bound) return undefined
  const local = inputValue(field, bound)
  if (stored && (side === 'min' ? stored < local : stored > local)) return undefined
  return local
}

function DateControl({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  stored,
}: FieldProps) {
  const { calendar: preference } = useUiPreferences()
  const { t, label: localized } = useMessages()
  const name = label ?? localized(field.label)
  const [entryCalendar, setEntryCalendar] = useState<CalendarSystem>('gregory')
  const calendar = preference === 'both' ? entryCalendar : preference
  const [open, setOpen] = useState(false)
  let normalized = toLatinDigits(value)
  try {
    if (value.startsWith('hijri:')) normalized = calendarIso(value.slice(6), 'islamic-umalqura')
  } catch {
    normalized = ''
  }
  const displayed =
    calendar === 'islamic-umalqura'
      ? value.startsWith('hijri:')
        ? value.slice(6)
        : calendarInput(value, calendar)
      : normalized
  const selected = /^\d{4}-\d{2}-\d{2}$/.test(normalized)
    ? new Date(`${normalized}T00:00:00`)
    : undefined
  const valid = selected !== undefined && !Number.isNaN(selected.getTime())
  // Limits the editor resolved for today (#115); the server refuses a value outside them.
  const first = dayBound(field, 'min')
  const last = dayBound(field, 'max')
  const kept = stored?.slice(0, 10)
  const outside =
    first || last
      ? (day: Date) => {
          const iso = format(day, 'yyyy-MM-dd')
          return (
            iso !== kept &&
            ((first !== undefined && iso < first) || (last !== undefined && iso > last))
          )
        }
      : undefined
  return (
    <div className="space-y-1">
      {preference === 'both' && (
        <div
          className="flex gap-1"
          role="group"
          aria-label={t('تقويم الإدخال: {field}', { field: name })}
        >
          <Button
            type="button"
            size="sm"
            variant={calendar === 'gregory' ? 'secondary' : 'ghost'}
            aria-pressed={calendar === 'gregory'}
            onClick={() => setEntryCalendar('gregory')}
          >
            {t('إدخال ميلادي')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={calendar === 'islamic-umalqura' ? 'secondary' : 'ghost'}
            aria-pressed={calendar === 'islamic-umalqura'}
            onClick={() => setEntryCalendar('islamic-umalqura')}
          >
            {t('إدخال هجري')}
          </Button>
        </div>
      )}
      <div className="flex gap-2">
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          dir="ltr"
          // No sample date: digits read as a stored value, and bidi reorders mixed text (#113).
          placeholder={
            calendar === 'islamic-umalqura'
              ? t('اكتب التاريخ الهجري أو اختره')
              : t('اكتب التاريخ أو اختره')
          }
          className="h-10 tabular-nums"
          value={displayed}
          disabled={disabled}
          required={field.required}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) =>
            onChange(
              calendar === 'islamic-umalqura' && event.target.value
                ? `hijri:${event.target.value}`
                : event.target.value
            )
          }
        />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-lg"
              disabled={disabled}
              aria-label={t('التقويم: {field}', { field: name })}
            >
              <CalendarDays />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            {calendar === 'islamic-umalqura' ? (
              <HijriCalendar
                value={valid ? normalized : ''}
                min={first}
                max={last}
                keep={kept}
                onSelect={(iso) => {
                  onChange(iso)
                  setOpen(false)
                }}
              />
            ) : (
              <Calendar
                mode="single"
                selected={valid ? selected : undefined}
                defaultMonth={valid ? selected : undefined}
                disabled={outside}
                onSelect={(date) => {
                  onChange(date ? format(date, 'yyyy-MM-dd') : '')
                  setOpen(false)
                }}
              />
            )}
          </PopoverContent>
        </Popover>
      </div>
      {calendar === 'islamic-umalqura' && (
        <p className="text-xs text-muted-foreground">
          {t('هجري · أم القرى')}{' '}
          {valid && <span dir="ltr">{t('({date} ميلادي)', { date: normalized })}</span>}
        </p>
      )}
      {preference === 'both' && calendar === 'gregory' && valid && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {t('الموافق هجريًا:')}{' '}
          <span dir="ltr">{calendarInput(normalized, 'islamic-umalqura')}</span> {t('هـ')}
        </p>
      )}
    </div>
  )
}

function DatetimeControl(props: FieldProps) {
  const { calendar } = useUiPreferences()
  const { t, label } = useMessages()
  if (calendar === 'gregory')
    return (
      <Input
        id={props.id}
        type="datetime-local"
        dir="ltr"
        className="h-10"
        value={props.value}
        min={timeBound(props.field, 'min', props.stored)}
        max={timeBound(props.field, 'max', props.stored)}
        disabled={props.disabled}
        required={props.field.required}
        aria-label={props.label}
        aria-invalid={Boolean(props.error)}
        aria-describedby={props.error ? `${props.id}-error` : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
    )
  const [date, time = '00:00'] = props.value.split('T')
  return (
    <div className="space-y-2">
      <DateControl
        {...props}
        value={date}
        onChange={(next) => props.onChange(next ? `${next}T${time}` : '')}
      />
      <Input
        type="time"
        dir="ltr"
        aria-label={t('الوقت: {field}', { field: props.label ?? label(props.field.label) })}
        value={time}
        disabled={props.disabled}
        onChange={(event) => props.onChange(`${date}T${event.target.value}`)}
      />
    </div>
  )
}

function JsonControl({ id, value, onChange, disabled, error, field, label }: FieldProps) {
  const { t } = useMessages()
  const [invalid, setInvalid] = useState('')
  const check = () => {
    if (!value.trim()) return setInvalid('')
    try {
      JSON.parse(value)
      setInvalid('')
    } catch {
      setInvalid(t('أدخل بيانات JSON صحيحة'))
    }
  }
  return (
    <div className="space-y-2">
      <Textarea
        id={id}
        dir="ltr"
        rows={6}
        spellCheck={false}
        className="font-mono text-xs"
        value={value}
        disabled={disabled}
        required={field.required}
        aria-label={label}
        aria-invalid={error || invalid ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={check}
      />
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled || !value.trim()}
          onClick={() => {
            try {
              onChange(JSON.stringify(JSON.parse(value), null, 2))
              setInvalid('')
            } catch {
              setInvalid(t('أدخل بيانات JSON صحيحة'))
            }
          }}
        >
          {t('تنسيق JSON')}
        </Button>
        {invalid && !error && (
          <p role="alert" className="text-xs text-destructive">
            {invalid}
          </p>
        )}
      </div>
    </div>
  )
}

/** Uploads on selection so the saved record only references an already-owned attachment id. */
function AttachmentControl({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  attachment,
  resource,
}: FieldProps) {
  const { t, label: localized } = useMessages()
  const [current, setCurrent] = useState<AttachmentValue | null>(attachment ?? null)
  const [progress, setProgress] = useState<number | null>(null)
  const [failure, setFailure] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const upload = async (file: File) => {
    setFailure('')
    setProgress(0)
    const body = new FormData()
    body.append('file', file)
    if (resource) body.append('resource', resource)
    body.append('field', field.key)
    try {
      const response = await axios.post<{ data: AttachmentValue }>('/attachments', body, {
        headers: { Accept: 'application/json' },
        withXSRFToken: true,
        onUploadProgress: (event) =>
          setProgress(event.total ? Math.round((event.loaded / event.total) * 100) : 50),
      })
      setCurrent(response.data.data)
      onChange(String(response.data.data.id))
    } catch (caught) {
      setFailure(
        axios.isAxiosError(caught)
          ? (caught.response?.data?.error?.message ?? t('تعذر رفع الملف. حاول مجدداً.'))
          : t('تعذر الاتصال بالخادم.')
      )
    } finally {
      setProgress(null)
      if (input.current) input.current.value = ''
    }
  }
  const shown = value && current && String(current.id) === value ? current : null
  return (
    <div className="space-y-2">
      <input
        ref={input}
        id={id}
        type="file"
        className="sr-only"
        disabled={disabled || progress !== null}
        aria-label={label}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />
      {shown ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-3 py-2 text-sm">
          <Paperclip size={15} className="text-muted-foreground" />
          <a
            href={shown.url}
            download={shown.name}
            className="text-primary underline-offset-4 hover:underline"
          >
            {shown.name}
          </a>
          <span className="text-xs text-muted-foreground">{fileSize(shown.size, t)}</span>
          <span className="ms-auto flex gap-1">
            <AttachmentPreviewButton file={shown} disabled={disabled} />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              <Upload size={14} />
              {t('استبدال')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              className="text-destructive"
              onClick={() => onChange('')}
            >
              <X size={14} />
              {t('إزالة')}
            </Button>
          </span>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || progress !== null}
          onClick={() => input.current?.click()}
        >
          <Upload size={15} />
          {progress === null ? t('اختيار ملف') : t('جارٍ الرفع {progress}%', { progress })}
        </Button>
      )}
      {progress !== null && (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-label={t('رفع {field}', { field: label ?? localized(field.label) })}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
        </div>
      )}
      {failure && (
        <p role="alert" className="text-xs text-destructive">
          {failure}
        </p>
      )}
    </div>
  )
}

/** The upload failure as the server worded it, or a generic Arabic message. */
function uploadFailure(caught: unknown, t: ReturnType<typeof useMessages>['t']) {
  return axios.isAxiosError(caught)
    ? (caught.response?.data?.error?.message ?? t('تعذر رفع الملف. حاول مجدداً.'))
    : t('تعذر الاتصال بالخادم.')
}

/**
 * Several files for one field: each selected file uploads on its own (with its own
 * progress) and joins the ordered list; files can be moved, removed and previewed. The
 * value is the JSON array of attachment ids the record saves; the server checks every
 * limit again.
 */
function MultipleAttachmentControl({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  attachments,
  resource,
}: FieldProps) {
  const { t, label: localized } = useMessages()
  // The editor sends the resolved limit; 10 is AdulaJS's default for older payloads.
  const max = field.type === 'attachment' ? (field.max ?? 10) : 10
  const [known, setKnown] = useState<AttachmentValue[]>(attachments ?? [])
  const [uploads, setUploads] = useState<{ key: string; name: string; progress: number }[]>([])
  const [failures, setFailures] = useState<{ key: string; text: string }[]>([])
  const [announcement, setAnnouncement] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // The latest value, so uploads finishing one after another append to each other.
  const latest = useRef(value)
  latest.current = value
  // A reloaded record brings its stored files; keep summaries of files uploaded here too.
  const storedIds = (attachments ?? []).map((file) => file.id).join(',')
  useEffect(() => {
    if (!attachments?.length) return
    setKnown((current) => [
      ...attachments,
      ...current.filter((file) => !attachments.some((stored) => stored.id === file.id)),
    ])
    // The stored ids decide a re-sync; a new array with the same files changes nothing.
  }, [storedIds])
  const ids = listValue(value).map(Number)
  const fileOf = (fileId: number) => known.find((file) => file.id === fileId)
  const nameOf = (fileId: number) => fileOf(fileId)?.name ?? t('ملف رقم {id}', { id: fileId })
  const save = (next: number[]) => {
    latest.current = listInput(next)
    onChange(latest.current)
  }
  const fail = (text: string) =>
    setFailures((current) => [...current, { key: `${Date.now()}-${current.length}`, text }])
  const upload = async (file: File, key: string) => {
    const body = new FormData()
    body.append('file', file)
    if (resource) body.append('resource', resource)
    body.append('field', field.key)
    try {
      const response = await axios.post<{ data: AttachmentValue }>('/attachments', body, {
        headers: { Accept: 'application/json' },
        withXSRFToken: true,
        onUploadProgress: (event) =>
          setUploads((current) =>
            current.map((entry) =>
              entry.key === key
                ? {
                    ...entry,
                    progress: event.total ? Math.round((event.loaded / event.total) * 100) : 50,
                  }
                : entry
            )
          ),
      })
      const stored = response.data.data
      setKnown((current) => [...current, stored])
      save([...listValue(latest.current).map(Number), stored.id])
      setAnnouncement(t('أُضيف الملف {name}', { name: stored.name }))
    } catch (caught) {
      fail(`${file.name}: ${uploadFailure(caught, t)}`)
    } finally {
      setUploads((current) => current.filter((entry) => entry.key !== key))
    }
  }
  const choose = async (chosen: File[]) => {
    setFailures([])
    if (input.current) input.current.value = ''
    const room = max - ids.length - uploads.length
    if (chosen.length > room) {
      fail(t('يمكن إرفاق {max} ملفات على الأكثر', { max }))
      return
    }
    const batch = chosen.map((file, index) => ({
      file,
      key: `${Date.now()}-${index}-${file.name}`,
    }))
    setUploads((current) => [
      ...current,
      ...batch.map(({ file, key }) => ({ key, name: file.name, progress: 0 })),
    ])
    // One after another, so the files keep the order they were chosen in.
    for (const { file, key } of batch) await upload(file, key)
  }
  // Moves and removals address the file by id, never by its position in a filtered list.
  const move = (fileId: number, offset: number) => {
    const from = ids.indexOf(fileId)
    const to = from + offset
    if (from < 0 || to < 0 || to >= ids.length) return
    const next = [...ids]
    next.splice(from, 1)
    next.splice(to, 0, fileId)
    save(next)
    setAnnouncement(
      t('نُقل الملف {name} إلى الموضع {position}', { name: nameOf(fileId), position: to + 1 })
    )
  }
  const remove = (fileId: number) => {
    save(ids.filter((entry) => entry !== fileId))
    setAnnouncement(t('أُزيل الملف {name}', { name: nameOf(fileId) }))
  }
  const busy = disabled || uploads.length > 0
  const name = label ?? localized(field.label)
  return (
    <div className="space-y-2">
      <input
        ref={input}
        id={id}
        type="file"
        multiple
        className="sr-only"
        disabled={busy || ids.length >= max}
        aria-label={label}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])]
          if (chosen.length) void choose(chosen)
        }}
      />
      {ids.length > 0 && (
        <ol className="divide-y rounded-md border bg-card text-sm" aria-label={name}>
          {ids.map((fileId, index) => {
            const file = fileOf(fileId)
            const fileName = nameOf(fileId)
            return (
              <li key={fileId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <Paperclip size={15} className="text-muted-foreground" />
                {file ? (
                  <>
                    <a
                      href={file.url}
                      download={file.name}
                      className="min-w-0 truncate text-primary underline-offset-4 hover:underline"
                    >
                      {file.name}
                    </a>
                    <span className="text-xs text-muted-foreground">
                      {fileSize(file.size, t)}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{fileName}</span>
                )}
                <span className="ms-auto flex gap-1">
                  {file && <AttachmentPreviewButton file={file} disabled={disabled} />}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy || index === 0}
                    aria-label={t('تقديم {name}', { name: fileName })}
                    onClick={() => move(fileId, -1)}
                  >
                    <ArrowUp size={14} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy || index === ids.length - 1}
                    aria-label={t('تأخير {name}', { name: fileName })}
                    onClick={() => move(fileId, 1)}
                  >
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    className="text-destructive"
                    aria-label={t('إزالة {name}', { name: fileName })}
                    onClick={() => remove(fileId)}
                  >
                    <X size={14} />
                    {t('إزالة')}
                  </Button>
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {uploads.map((entry) => (
        <div key={entry.key} className="space-y-1">
          <p className="truncate text-xs text-muted-foreground">
            {t('جارٍ رفع {name} {progress}%', { name: entry.name, progress: entry.progress })}
          </p>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={entry.progress}
            aria-label={t('رفع {field}', { field: entry.name })}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${entry.progress}%` }}
            />
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={busy || ids.length >= max}
          onClick={() => input.current?.click()}
        >
          <Upload size={15} />
          {t('إضافة ملفات')}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t('{count} من {max} ملفات', { count: ids.length, max })}
        </span>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {failures.map((failure) => (
        <p key={failure.key} role="alert" className="text-xs text-destructive">
          {failure.text}
        </p>
      ))}
    </div>
  )
}

type OptionPage = { data: Option[]; nextCursor: string | null }
/**
 * Server-side search through the authorized options route; keyset "more" keeps large
 * relations usable. A new search keeps the chosen records so their titles stay known.
 */
function useRelationOptions(
  options: Option[],
  relation: RelationSource | undefined,
  chosen: string[]
) {
  const { t } = useMessages()
  const [search, setSearch] = useState('')
  const [loaded, setLoaded] = useState<Option[]>(options)
  const [cursor, setCursor] = useState<string | null>(null)
  const [fetched, setFetched] = useState(false)
  const [failure, setFailure] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const http = useHttp<Record<string, never>, OptionPage>({})
  const load = async (more: boolean, term = search) => {
    if (!relation) return
    setFailure('')
    const url = new URL(relation.url, window.location.origin)
    if (term && relation.searchable) url.searchParams.set('search', term)
    if (more && cursor) url.searchParams.set('cursor', cursor)
    try {
      const page = await http.get(url.pathname + url.search)
      if (!page) return
      setFetched(true)
      setCursor(page.nextCursor)
      setLoaded((previous) => {
        const keep = more ? previous : previous.filter((option) => chosen.includes(option.value))
        return [
          ...new Map([...keep, ...page.data].map((option) => [option.value, option])).values(),
        ]
      })
    } catch {
      setFailure(t('تعذر تحميل الخيارات'))
    }
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  const searchable = Boolean(relation?.searchable)
  const find = (key: string) =>
    loaded.find((option) => option.value === key) ?? options.find((option) => option.value === key)
  const typed = (term: string) => {
    setSearch(term)
    if (!searchable) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void load(false, term), 300)
  }
  const opened = () => {
    if (relation && !fetched) void load(false, '')
  }
  return { search, typed, loaded, cursor, failure, http, load, find, opened, searchable }
}

function RelationCombobox({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  options = [],
  relation,
}: FieldProps) {
  const { t, label: localized } = useMessages()
  const [open, setOpen] = useState(false)
  const listId = useId()
  const { search, typed, loaded, cursor, failure, http, load, find, opened, searchable } =
    useRelationOptions(options, relation, value ? [value] : [])
  const current = find(value)
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) opened()
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          role="combobox"
          variant="outline"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          disabled={disabled}
          className={`h-10 w-full justify-between font-normal ${current ? '' : 'text-muted-foreground'}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            {field.type === 'user' && current && /^\d+$/.test(current.value) ? (
              <UserAvatar
                user={{
                  id: Number(current.value),
                  name: current.label,
                  avatarUrl: current.avatarUrl,
                }}
                size="sm"
              />
            ) : null}
            <span className="truncate" dir="auto">
              {current?.label ??
                (value
                  ? `#${value}`
                  : field.type === 'user'
                    ? t('اختر مستخدماً')
                    : field.type === 'orgUnit'
                      ? t('اختر وحدة')
                      : t('اختر سجلاً'))}
            </span>
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
        <Command shouldFilter={!searchable} filter={foldedFilter}>
          <CommandInput
            placeholder={
              field.type === 'user'
                ? t('ابحث بالاسم')
                : field.type === 'orgUnit'
                  ? t('ابحث بالاسم أو الرمز')
                  : searchable
                  ? t('ابحث في السجلات المرتبطة')
                  : t('تصفية الخيارات')
            }
            aria-label={t('البحث في {field}', { field: label ?? localized(field.label) })}
            value={search}
            onValueChange={typed}
          />
          <CommandList id={listId}>
            <CommandEmpty>
              {http.processing ? t('جارٍ البحث...') : t('لا توجد سجلات مطابقة')}
            </CommandEmpty>
            <CommandGroup>
              {value && !field.required && (
                <CommandItem
                  value="__none__"
                  onSelect={() => {
                    onChange('')
                    setOpen(false)
                  }}
                >
                  <X />
                  {t('بدون اختيار')}
                </CommandItem>
              )}
              {loaded.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  keywords={[option.label]}
                  onSelect={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                >
                  <Check className={option.value === value ? 'opacity-100' : 'opacity-0'} />
                  {field.type === 'user' && /^\d+$/.test(option.value) ? (
                    <UserAvatar
                      user={{
                        id: Number(option.value),
                        name: option.label,
                        avatarUrl: option.avatarUrl,
                      }}
                      size="xs"
                    />
                  ) : null}
                  <span dir="auto">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            {cursor && (
              <div className="border-t p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={http.processing}
                  onClick={() => void load(true)}
                >
                  {http.processing ? t('جارٍ التحميل...') : t('المزيد')}
                </Button>
              </div>
            )}
            {failure && (
              <p role="alert" className="p-2 text-xs text-destructive">
                {failure}
              </p>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/**
 * manyToMany: the same authorized options search as belongsTo, choosing several records.
 * Chosen records show as removable badges; the list stays open while picking.
 */
function RelationMultiPicker({
  id,
  value,
  onChange,
  disabled,
  error,
  field,
  label,
  options = [],
  relation,
}: FieldProps) {
  const { t, label: localized } = useMessages()
  const [open, setOpen] = useState(false)
  const listId = useId()
  const selected = listValue(value)
  const { search, typed, loaded, cursor, failure, http, load, find, opened, searchable } =
    useRelationOptions(options, relation, selected)
  const name = label ?? localized(field.label)
  const toggle = (key: string) =>
    onChange(
      listInput(
        selected.includes(key) ? selected.filter((entry) => entry !== key) : [...selected, key]
      )
    )
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) opened()
      }}
    >
      {/* The list anchors below the chosen badges, so it never covers them. */}
      <PopoverAnchor asChild>
        <div className="space-y-2">
          <PopoverTrigger asChild>
            <Button
              id={id}
              type="button"
              role="combobox"
              variant="outline"
              aria-expanded={open}
              aria-controls={listId}
              aria-label={label}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              disabled={disabled}
              className={`h-10 w-full justify-between font-normal ${selected.length ? '' : 'text-muted-foreground'}`}
            >
              <span className="truncate" dir="auto">
                {selected.length
                  ? t('{count} محدد', { count: selected.length })
                  : t('اختر سجلاً أو أكثر')}
              </span>
              <ChevronsUpDown className="opacity-50" />
            </Button>
          </PopoverTrigger>
          {selected.length > 0 && (
            <ul
              className="flex flex-wrap gap-1.5"
              aria-label={t('المحدد في {field}', { field: name })}
            >
              {selected.map((key) => {
                const title = find(key)?.label ?? `#${key}`
                return (
                  <li key={key}>
                    <Badge variant="secondary" className="gap-1 py-0.5 pe-0.5 font-normal">
                      {title}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={disabled}
                        aria-label={t('إزالة {record}', { record: title })}
                        onClick={() => toggle(key)}
                      >
                        <X />
                      </Button>
                    </Badge>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent className="w-(--radix-popper-anchor-width) min-w-64 p-0" align="start">
        <Command shouldFilter={!searchable} filter={foldedFilter}>
          <CommandInput
            placeholder={searchable ? t('ابحث في السجلات المرتبطة') : t('تصفية الخيارات')}
            aria-label={t('البحث في {field}', { field: name })}
            value={search}
            onValueChange={typed}
          />
          <CommandList id={listId}>
            <CommandEmpty>
              {http.processing ? t('جارٍ البحث...') : t('لا توجد سجلات مطابقة')}
            </CommandEmpty>
            <CommandGroup>
              {loaded.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  keywords={[option.label]}
                  aria-checked={selected.includes(option.value)}
                  onSelect={() => toggle(option.value)}
                >
                  <Check
                    className={selected.includes(option.value) ? 'opacity-100' : 'opacity-0'}
                  />
                  <span dir="auto">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            {cursor && (
              <div className="border-t p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={http.processing}
                  onClick={() => void load(true)}
                >
                  {http.processing ? t('جارٍ التحميل...') : t('المزيد')}
                </Button>
              </div>
            )}
            {failure && (
              <p role="alert" className="p-2 text-xs text-destructive">
                {failure}
              </p>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

let rowSequence = 0
export function newInlineRow(fields: Field[]): InlineRow {
  rowSequence += 1
  return {
    key: `new-${rowSequence}`,
    values: Object.fromEntries(
      fields.map((field) => [field.key, field.type === 'boolean' ? 'false' : ''])
    ),
    dirty: true,
  }
}

/** Inline hasMany rows: new rows, versioned updates and explicit `_delete` markers in one editable table. */
export function InlineRows({
  field,
  inline,
  rows,
  onChange,
  errors = {},
  sectionError,
  disabled,
  resource,
}: {
  field: Field
  inline: InlineDefinition
  rows: InlineRow[]
  onChange: (rows: InlineRow[]) => void
  errors?: Record<string, Record<string, string>>
  sectionError?: string
  disabled?: boolean
  resource: string
}) {
  const update = (key: string, patch: Partial<InlineRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  const editable = (row: InlineRow, key: string) =>
    row.id === undefined
      ? inline.createFields.includes(key)
      : Boolean(inline.permissions[String(row.id)]?.update) &&
        (inline.updateFields[String(row.id)] ?? []).includes(key)
  const { t, label } = useMessages()
  const live = rows.filter((row) => !row.deleted)
  // Row files upload for the child resource and field, which is what the child's own
  // write claims; a saved row shows its stored files (ADR 047).
  const childResource = (field as { resource?: string }).resource ?? resource
  const storedValue = (row: InlineRow, key: string) =>
    row.id === undefined
      ? undefined
      : inline.rows.find((entry) => String(entry.id) === String(row.id))?.[key]
  return (
    <section aria-label={label(field.label)} className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-7 py-4">
        <div>
          <h2 className="text-sm font-semibold">{label(field.label)}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {live.length ? t('{count} بند', { count: live.length }) : t('لا توجد بنود بعد')}
            {inline.hasMore && ` · ${t('تظهر أول 100 بند فقط')}`}
          </p>
        </div>
        {inline.canCreate && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange([...rows, newInlineRow(inline.fields)])}
          >
            <Plus size={15} />
            {t('إضافة بند')}
          </Button>
        )}
      </div>
      {sectionError && (
        <p role="alert" className="border-b px-7 py-3 text-sm text-destructive">
          {sectionError}
        </p>
      )}
      {rows.length > 0 && (
        <div>
          <Table className="min-w-[560px]">
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                {inline.fields.map((child) => (
                  <TableHead key={child.key}>
                    {label(child.label)}
                    {child.required && (
                      <span className="text-destructive" aria-hidden="true">
                        {' '}
                        *
                      </span>
                    )}
                  </TableHead>
                ))}
                <TableHead className="w-24">
                  <span className="sr-only">{t('الإجراء')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => {
                const number = index + 1
                const rowErrors = errors[row.key] ?? {}
                // A child whose visibleWhen does not hold in this row shows no control.
                const rowHidden = hiddenFields(inline.fields, row.values)
                return (
                  <TableRow
                    key={row.key}
                    aria-label={t('بند {number}', { number })}
                    className={`align-top ${row.deleted ? 'bg-destructive/5 opacity-60' : ''}`}
                  >
                    <TableCell className="tabular-nums text-muted-foreground">{number}</TableCell>
                    {inline.fields.map((child) => (
                      <TableCell key={child.key} className="min-w-40">
                        {rowHidden.has(child.key) ? (
                          <span className="text-muted-foreground" aria-hidden="true">
                            —
                          </span>
                        ) : (
                          <FieldControl
                            field={child}
                            id={`${field.key}-${row.key}-${child.key}`}
                            label={t('{field} للبند {number}', { field: label(child.label), number })}
                            value={row.values[child.key] ?? ''}
                            disabled={disabled || row.deleted || !editable(row, child.key)}
                            error={rowErrors[child.key]}
                            resource={childResource}
                            attachment={
                              child.type === 'attachment' &&
                              isAttachment(storedValue(row, child.key))
                                ? (storedValue(row, child.key) as AttachmentValue)
                                : null
                            }
                            attachments={
                              child.type === 'attachment' &&
                              Array.isArray(storedValue(row, child.key))
                                ? (storedValue(row, child.key) as unknown[]).filter(isAttachment)
                                : undefined
                            }
                            relation={
                              child.type === 'belongsTo' || child.type === 'user'
                                ? {
                                    url: `/resources/${(field as { resource?: string }).resource}/options/${child.key}`,
                                    searchable: child.type === 'user',
                                  }
                                : undefined
                            }
                            onChange={(value) =>
                              update(row.key, {
                                values: { ...row.values, [child.key]: value },
                                dirty: true,
                              })
                            }
                          />
                        )}
                        {!rowHidden.has(child.key) && rowErrors[child.key] && (
                          <p role="alert" className="mt-1 text-xs text-destructive">
                            {rowErrors[child.key]}
                          </p>
                        )}
                      </TableCell>
                    ))}
                    <TableCell>
                      {row.id === undefined ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={disabled}
                          aria-label={t('إزالة البند {number}', { number })}
                          onClick={() => onChange(rows.filter((entry) => entry.key !== row.key))}
                        >
                          <Trash2 className="text-destructive" />
                        </Button>
                      ) : inline.permissions[String(row.id)]?.delete ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={disabled}
                          aria-label={
                            row.deleted
                              ? t('التراجع عن حذف البند {number}', { number })
                              : t('حذف البند {number}', { number })
                          }
                          onClick={() => update(row.key, { deleted: !row.deleted })}
                        >
                          {row.deleted ? <Undo2 /> : <Trash2 className="text-destructive" />}
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
