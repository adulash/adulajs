import { defineResource } from 'adula'

/**
 * The consumer of person profiles (ADR 058 §7): the staff application's job data about a
 * person, one live profile per person, the person fixed once created. The person's name,
 * e-mail and sign-in stay in core; the person page shows this profile as a tab.
 */
export default defineResource({
  name: 'staff_profiles',
  label: { ar: 'الملف الوظيفي', en: 'Job profile' },
  recordLabel: { ar: 'ملف وظيفي', en: 'Job profile' },
  scoped: false,
  personProfile: true,
  nav: false,
  fields: {
    jobTitle: { type: 'string', label: { ar: 'المسمى الوظيفي', en: 'Job title' } },
    licenseNo: { type: 'string', label: { ar: 'رقم الترخيص', en: 'License number' } },
    hiredOn: { type: 'date', label: { ar: 'تاريخ التعيين', en: 'Hired on' } },
  },
  list: ['jobTitle', 'licenseNo'],
  form: ['jobTitle', 'licenseNo', 'hiredOn'],
  show: ['jobTitle', 'licenseNo', 'hiredOn'],
  actions: ['view', 'create', 'update', 'delete'],
})
