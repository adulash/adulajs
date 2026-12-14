import type { Module } from 'adula'
import facilityProfiles from './resources/facility_profiles.js'

/**
 * The system's organization application: it declares the unit types (ADR 057 §1) and where a
 * unit code is unique (§3). `root` and
 * `department` keep the units the other suites create valid; region → facility → clinic is
 * the ADR's example of allowed parents. A facility has the profile of §2.
 */
export default {
  name: 'organization',
  reference: true,
  label: { ar: 'الهيكل التنظيمي', en: 'Organization' },
  dependsOn: [],
  resources: [facilityProfiles],
  orgUnitTypes: [
    { key: 'root', label: { ar: 'الجذر', en: 'Root' }, parents: [null] },
    { key: 'department', label: { ar: 'قسم', en: 'Department' } },
    { key: 'region', label: { ar: 'منطقة', en: 'Region' }, parents: ['root'] },
    { key: 'facility', label: { ar: 'منشأة', en: 'Facility' }, parents: ['region'] },
    { key: 'clinic', label: { ar: 'عيادة', en: 'Clinic' }, parents: ['facility'] },
  ],
  // One code names one unit in the whole system (ADR 057 §3), the kit index.
  orgUnitCode: { unique: 'system' },
} satisfies Module
