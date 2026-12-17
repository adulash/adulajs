import { defineResource } from 'adula'

/**
 * The employees application's job data about a person (ADR 058 §7): one live profile per
 * person, the person fixed once created. The person's name, e-mail and sign-in stay in core
 * `users`; the facility is the unit itself (ADR 057 §4). Decided in docs/domain-model.md.
 */
export default defineResource({
  name: 'employees',
  label: { ar: 'الموظفون', en: 'Employees' },
  recordLabel: { ar: 'موظف', en: 'Employee' },
  scoped: false,
  personProfile: true,
  fields: {
    employeeNo: {
      type: 'string',
      required: true,
      searchable: true,
      sortable: true,
      label: { ar: 'الرقم الوظيفي', en: 'Employee number' },
    },
    jobTitle: {
      type: 'string',
      searchable: true,
      label: { ar: 'المسمى الوظيفي', en: 'Job title' },
    },
    facility: {
      type: 'orgUnit',
      types: ['facility'],
      required: true,
      filterable: true,
      label: { ar: 'المنشأة', en: 'Facility' },
    },
    hiredOn: { type: 'date', label: { ar: 'تاريخ التعيين', en: 'Hired on' } },
  },
  unique: [['employeeNo']],
  list: ['person', 'employeeNo', 'jobTitle', 'facility'],
  form: ['person', 'employeeNo', 'jobTitle', 'facility', 'hiredOn'],
  show: ['person', 'employeeNo', 'jobTitle', 'facility', 'hiredOn'],
  actions: ['view', 'create', 'update'],
  // Reasons in docs/domain-model.md (ADR 063).
  features: ['history', 'export'],
})
