import type { Module } from 'adula'

/**
 * The system's organization application: it declares the unit types (ADR 057 §1). `root` and
 * `department` keep the units the other suites create valid; region → facility → clinic is
 * the ADR's example of allowed parents.
 */
export default {
  name: 'organization',
  reference: true,
  label: { ar: 'الهيكل التنظيمي', en: 'Organization' },
  dependsOn: [],
  resources: [],
  orgUnitTypes: [
    { key: 'root', label: { ar: 'الجذر', en: 'Root' }, parents: [null] },
    { key: 'department', label: { ar: 'قسم', en: 'Department' } },
    { key: 'region', label: { ar: 'منطقة', en: 'Region' }, parents: ['root'] },
    { key: 'facility', label: { ar: 'منشأة', en: 'Facility' }, parents: ['region'] },
    { key: 'clinic', label: { ar: 'عيادة', en: 'Clinic' }, parents: ['facility'] },
  ],
} satisfies Module
