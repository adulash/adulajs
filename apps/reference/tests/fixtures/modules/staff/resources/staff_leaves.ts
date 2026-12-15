import { defineResource } from 'adula'

/**
 * The consumer of related columns (ADR 062): the leave calendar is seen across units, while
 * `employee.jobTitle` and `employee.phone` show only for employees whose file the reader may
 * view; the others read «غير متاح». No copy of the employee's data is kept on the leave.
 */
export default defineResource({
  name: 'staff_leaves',
  label: { ar: 'إجازات الموظفين', en: 'Employee leaves' },
  recordLabel: { ar: 'إجازة', en: 'Leave' },
  scoped: false,
  fields: {
    employee: {
      type: 'belongsTo',
      resource: 'staff_files',
      required: true,
      label: { ar: 'الموظف', en: 'Employee' },
    },
    startsOn: {
      type: 'date',
      required: true,
      sortable: true,
      label: { ar: 'تاريخ البداية', en: 'Start date' },
    },
    days: { type: 'integer', required: true, label: { ar: 'عدد الأيام', en: 'Days' } },
  },
  list: ['employee', 'employee.jobTitle', 'startsOn', 'days'],
  form: ['employee', 'startsOn', 'days'],
  show: ['employee', 'employee.jobTitle', 'employee.phone', 'startsOn', 'days'],
  actions: ['view', 'create'],
})
