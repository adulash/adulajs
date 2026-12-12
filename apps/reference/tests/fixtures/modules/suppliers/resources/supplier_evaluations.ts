import { defineResource } from 'adula'

/** The calendar day `days` after a YYYY-MM-DD date. */
const after = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/**
 * The consumer of per-request defaults and date limits (#115): an evaluation is dated today
 * by default and never in the future, its next review defaults to 90 days after the day it
 * is created and is never in the past, and its supplier starts on the only one the
 * evaluator may choose. Its unit follows the supplier. A supplier's record dialog lists its
 * evaluations, the consumer of related records (ADR 060).
 */
export default defineResource({
  name: 'supplier_evaluations',
  label: { ar: 'تقييمات الموردين', en: 'Supplier evaluations' },
  recordLabel: { ar: 'تقييم مورد', en: 'Supplier evaluation' },
  scoped: true,
  scope: { from: 'supplierId' },
  fields: {
    supplierId: {
      type: 'belongsTo',
      resource: 'suppliers',
      required: true,
      label: { ar: 'المورد', en: 'Supplier' },
      // A supplier's dialog lists its newest evaluations (ADR 060).
      related: { label: { ar: 'التقييمات', en: 'Evaluations' } },
    },
    evaluatedOn: {
      type: 'date',
      required: true,
      default: 'today',
      max: 'today',
      sortable: true,
      label: { ar: 'تاريخ التقييم', en: 'Evaluation date' },
    },
    nextReviewOn: {
      type: 'date',
      default: ({ today }) => after(today, 90),
      min: 'today',
      label: { ar: 'موعد المراجعة التالية', en: 'Next review' },
    },
    notes: { type: 'text', label: { ar: 'ملاحظات', en: 'Notes' } },
  },
  list: ['supplierId', 'evaluatedOn', 'nextReviewOn'],
  form: ['supplierId', 'evaluatedOn', 'nextReviewOn', 'notes'],
  show: ['supplierId', 'evaluatedOn', 'nextReviewOn', 'notes'],
  actions: ['view', 'create', 'update', 'delete'],
  // «مواعيد المراجعة», the suppliers application's designed page, lists them (#217).
  nav: false,
})
