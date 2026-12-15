import type { Module } from 'adula'
import staffFiles from './resources/staff_files.js'
import staffLeaves from './resources/staff_leaves.js'
import staffProfiles from './resources/staff_profiles.js'

// The consumer of related columns (ADR 062) and of person profiles (ADR 058 §7), a test
// fixture like the other example modules (ADR 017): the normal runtime registers no example
// module.
export default {
  name: 'staff',
  reference: true,
  label: { ar: 'شؤون الموظفين', en: 'Staff' },
  dependsOn: [],
  resources: [staffFiles, staffLeaves, staffProfiles],
} satisfies Module
