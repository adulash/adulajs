import { defineResource } from 'adula'

/**
 * The consumer of optional scope parents (#132, ADR 029 addendum): a visit lives in the
 * unit of its supplier, else of its supply category, else the organization root. Both
 * parents are optional, the client never sends the unit, and the form shows no unit picker.
 * When a supplier or a category moves unit, the suppliers listener rehomes its visits.
 */
export default defineResource({
  name: 'supplier_visits',
  label: { ar: 'زيارات الموردين', en: 'Supplier visits' },
  recordLabel: { ar: 'زيارة مورد', en: 'Supplier visit' },
  scoped: true,
  scope: { from: 'supplierId', or: ['categoryId'], fallback: 'root' },
  fields: {
    supplierId: {
      type: 'belongsTo',
      resource: 'suppliers',
      label: { ar: 'المورد', en: 'Supplier' },
    },
    categoryId: {
      type: 'belongsTo',
      resource: 'supply_categories',
      label: { ar: 'فئة التوريد', en: 'Supply category' },
    },
    purpose: {
      type: 'string',
      required: true,
      max: 200,
      searchable: true,
      label: { ar: 'الغرض من الزيارة', en: 'Purpose' },
    },
  },
  list: ['purpose', 'supplierId', 'categoryId'],
  form: ['supplierId', 'categoryId', 'purpose'],
  show: ['supplierId', 'categoryId', 'purpose'],
  title: ['purpose'],
  actions: ['view', 'create', 'update', 'delete'],
})
