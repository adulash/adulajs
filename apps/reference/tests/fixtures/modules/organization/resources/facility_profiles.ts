import { defineResource } from 'adula'

/**
 * The consumer of unit profiles (ADR 057 §2): the organization application's own facts
 * about a facility, one live profile per facility unit, its unit fixed once created. The
 * unit's name, type and code stay in org_units; the unit page shows this profile as a tab.
 */
export default defineResource({
  name: 'facility_profiles',
  label: { ar: 'ملف المنشأة', en: 'Facility profile' },
  recordLabel: { ar: 'ملف منشأة', en: 'Facility profile' },
  scoped: true,
  orgUnitProfile: { types: ['facility'] },
  nav: false,
  fields: {
    tradeName: { type: 'string', label: { ar: 'الاسم التجاري', en: 'Trade name' } },
    beds: { type: 'integer', min: 0, label: { ar: 'عدد الأسرّة', en: 'Beds' } },
    licenseExpiry: { type: 'date', label: { ar: 'انتهاء الترخيص', en: 'License expiry' } },
  },
  list: ['tradeName', 'beds', 'licenseExpiry'],
  form: ['tradeName', 'beds', 'licenseExpiry'],
  show: ['tradeName', 'beds', 'licenseExpiry'],
  actions: ['view', 'create', 'update', 'delete'],
})
