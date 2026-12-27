import type { Module } from 'adula'
import supplyCategories from './resources/supply_categories.js'
import suppliers from './resources/suppliers.js'
import supplierEvaluations from './resources/supplier_evaluations.js'
import supplierVisits from './resources/supplier_visits.js'

// The consumer of the 2.2 field types (ADR 045). A test fixture like the other example
// modules (ADR 017): the normal runtime registers no example module.
export default {
  name: 'suppliers',
  reference: true,
  label: { ar: 'الموردون', en: 'Suppliers' },
  dependsOn: [],
  resources: [supplyCategories, suppliers, supplierEvaluations, supplierVisits],
  // The consumer of application pages (#217): «مواعيد المراجعة» is the first tab, then the
  // suppliers list (`tabs` orders them), then the categories; the evaluations list is
  // `nav: false`, the page shows it.
  pages: [
    {
      key: 'reviews',
      label: { ar: 'مواعيد المراجعة', en: 'Review schedule' },
      route: '/suppliers/reviews',
      resource: 'supplier_evaluations',
      icon: 'calendar-clock',
    },
  ],
  tabs: ['reviews', 'suppliers'],
  // The consumer of application shortcuts (#239): orders and their receipts are one click away
  // from the suppliers, for whoever may open them.
  links: [{ module: 'orders' }, { module: 'orders', tab: 'order_receipts' }],
  defaultRoles: [
    {
      key: 'suppliers_manager',
      name: 'مدير الموردين',
      permissionLevel: 1,
      rules: [
        { subject: 'suppliers', action: 'view' },
        { subject: 'suppliers', action: 'create' },
        { subject: 'suppliers', action: 'update' },
        { subject: 'suppliers', action: 'delete' },
        { subject: 'supply_categories', action: 'view' },
        { subject: 'supply_categories', action: 'create' },
      ],
    },
  ],
} satisfies Module
