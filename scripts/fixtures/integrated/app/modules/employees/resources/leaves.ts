import { defineResource } from 'adula'

/**
 * Leaves of the employees application (decision ladder rung 4, docs/domain-model.md). A leave
 * keeps only its employee: the facility is read through the link (`employee.facility`) for
 * the facility manager's rules (ADR 059, ADR 064) and the employee's dialog lists the
 * employee's leaves (ADR 060). Nothing of the employee is copied.
 */
export default defineResource({
  name: 'leaves',
  label: { ar: 'الإجازات', en: 'Leaves' },
  recordLabel: { ar: 'إجازة', en: 'Leave' },
  scoped: false,
  fields: {
    employee: {
      type: 'belongsTo',
      resource: 'employees',
      required: true,
      filterable: true,
      label: { ar: 'الموظف', en: 'Employee' },
      related: { label: { ar: 'الإجازات', en: 'Leaves' } },
    },
    startsOn: {
      type: 'date',
      required: true,
      sortable: true,
      filterable: true,
      label: { ar: 'تاريخ البداية', en: 'Start date' },
    },
    endsOn: {
      type: 'date',
      required: true,
      sortable: true,
      label: { ar: 'تاريخ النهاية', en: 'End date' },
    },
    kind: {
      type: 'lookup',
      group: 'leave_kind',
      required: true,
      filterable: true,
      label: { ar: 'النوع', en: 'Kind' },
    },
    status: {
      type: 'lookup',
      group: 'leave_status',
      required: true,
      filterable: true,
      label: { ar: 'الحالة', en: 'Status' },
    },
    notes: { type: 'text', label: { ar: 'ملاحظات', en: 'Notes' } },
  },
  list: ['employee', 'employee.jobTitle', 'startsOn', 'endsOn', 'kind', 'status'],
  form: ['employee', 'startsOn', 'endsOn', 'kind', 'status', 'notes'],
  show: ['employee', 'employee.jobTitle', 'startsOn', 'endsOn', 'kind', 'status', 'notes'],
  actions: ['view', 'create', 'update'],
  // Reasons in docs/domain-model.md (ADR 063).
  features: ['history', 'export'],
})
