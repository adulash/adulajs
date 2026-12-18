import { ROLE_UNIT, type Module } from 'adula'
import employees from './resources/employees.js'
import leaves from './resources/leaves.js'

/**
 * «الموظفين»: the system's first application (decision ladder rung 5) and, until a dedicated
 * one exists, its organization application: it declares the unit types (ADR 057 §1).
 * Roles: the structure rule (ADR 057 §5) gives unit creation to the regional manager at the
 * region, never to the facility manager; both see the employees of their unit (ADR 064).
 */
const employeesModule: Module = {
  name: 'employees',
  label: { ar: 'الموظفين', en: 'Employees' },
  dependsOn: [],
  resources: [employees, leaves],
  // «التشغيل» shows employees by facility and stores nothing (rungs 1 and 3); first tab.
  // Tabs: «التشغيل», «الموظفون», «الإجازات».
  pages: [
    {
      key: 'operations',
      label: { ar: 'التشغيل', en: 'Operations' },
      route: '/employees/operations',
      resource: 'employees',
    },
  ],
  orgUnitTypes: [
    { key: 'root', label: { ar: 'الشركة', en: 'Company' }, parents: [null] },
    { key: 'region', label: { ar: 'منطقة', en: 'Region' }, parents: ['root'] },
    { key: 'facility', label: { ar: 'منشأة', en: 'Facility' }, parents: ['region'] },
    { key: 'department', label: { ar: 'قسم', en: 'Department' }, parents: ['facility'] },
  ],
  orgUnitCode: { unique: 'system' },
  lookups: {
    leave_kind: [
      { key: 'annual', label: { ar: 'سنوية', en: 'Annual' } },
      { key: 'sick', label: { ar: 'مرضية', en: 'Sick' } },
      { key: 'emergency', label: { ar: 'طارئة', en: 'Emergency' } },
    ],
    leave_status: [
      { key: 'pending', label: { ar: 'قيد المراجعة', en: 'Pending' } },
      { key: 'approved', label: { ar: 'معتمدة', en: 'Approved' } },
      { key: 'rejected', label: { ar: 'مرفوضة', en: 'Rejected' } },
    ],
  },
  defaultRoles: [
    {
      key: 'hr_manager',
      name: 'مدير شؤون الموظفين',
      rules: [
        { subject: 'employees', action: 'view' },
        { subject: 'employees', action: 'create' },
        { subject: 'employees', action: 'update' },
        { subject: 'leaves', action: 'view' },
        { subject: 'leaves', action: 'create' },
        { subject: 'leaves', action: 'update' },
      ],
    },
    {
      key: 'regional_manager',
      name: 'مدير المنطقة',
      rules: [
        { subject: 'employees', action: 'view', conditions: { facility: ROLE_UNIT } },
        { subject: 'leaves', action: 'view', conditions: { 'employee.facility': ROLE_UNIT } },
        { subject: 'core.org_units', action: 'create' },
      ],
    },
    {
      key: 'facility_manager',
      name: 'مدير المنشأة',
      rules: [
        { subject: 'employees', action: 'view', conditions: { facility: ROLE_UNIT } },
        // The facility manager's right over leaves crosses the employee link (ADR 064).
        ...(['view', 'create', 'update'] as const).map((action) => ({
          subject: 'leaves',
          action,
          conditions: { 'employee.facility': ROLE_UNIT },
        })),
      ],
    },
  ],
}

export default employeesModule
