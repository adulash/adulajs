import { defineResource } from 'adula'

/**
 * Employee files, scoped to the employee's unit: a facility manager sees the files of the
 * facility, a region manager those of every facility in the region (owner, 2026-12-13).
 */
export default defineResource({
  name: 'staff_files',
  label: { ar: 'ملفات الموظفين', en: 'Employee files' },
  recordLabel: { ar: 'ملف موظف', en: 'Employee file' },
  scoped: true,
  fields: {
    name: {
      type: 'string',
      required: true,
      searchable: true,
      sortable: true,
      label: { ar: 'الاسم', en: 'Name' },
    },
    jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
    phone: { type: 'phone', label: { ar: 'الهاتف', en: 'Phone' } },
  },
  title: ['name'],
  list: ['name', 'jobTitle', 'phone'],
  form: ['name', 'jobTitle', 'phone'],
  show: ['name', 'jobTitle', 'phone'],
  actions: ['view', 'create', 'update'],
})
