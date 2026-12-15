import db from '@adonisjs/lucid/services/db'
import { adula } from '#services/adula'
import { seedActor, type UiActor } from '#tests/helpers/ui_fixtures'

/**
 * The owner's case for related columns (ADR 062, 2026-12-13): «مدير المنشأة يرى موظفيه، ومدير
 * القسم أو الإقليم يرى منشآت وملفات موظفيه». A region with one facility, another region, a
 * manager of each level with unit-scoped roles, and one leave per employee.
 */
export async function seedStaffUnits() {
  const rules = [
    { subject: 'staff_leaves', action: 'view' },
    { subject: 'staff_files', action: 'view' },
  ]
  const regionManager = await seedActor(rules, { fullName: 'مدير الإقليم' })
  const region = await db
    .from('org_units')
    .where('id', regionManager.orgUnitId)
    .select('path')
    .first()
  const [facility] = await db
    .table('org_units')
    .insert({
      name: `منشأة ${regionManager.user.id}`,
      type: 'department',
      path: `${region.path}.f${regionManager.user.id}`,
    })
    .returning('id')
  const facilityManager: UiActor = await seedActor(rules, {
    fullName: 'مدير المنشأة',
    orgUnitId: Number(facility.id),
  })
  const elsewhere = await seedActor(rules, { fullName: 'مدير إقليم آخر' })
  const employees: Record<string, number> = {}
  for (const [key, unit, deleted] of [
    ['atFacility', Number(facility.id), false],
    ['atRegion', regionManager.orgUnitId, false],
    ['elsewhere', elsewhere.orgUnitId, false],
    ['gone', Number(facility.id), true],
  ] as const) {
    const saved = await adula().resources.systemSave(
      'staff_files',
      {
        name: `موظف ${key} ${regionManager.user.id}`,
        jobTitle: `مسمى ${key}`,
        phone: '+966500000000',
        orgUnitId: unit,
      },
      undefined,
      { actorId: regionManager.user.id }
    )
    employees[key] = Number(saved.id)
    await adula().resources.systemSave(
      'staff_leaves',
      { employee: employees[key], startsOn: '2026-12-20', days: 3 },
      undefined,
      { actorId: regionManager.user.id }
    )
    if (deleted)
      await db
        .from('staff_files')
        .where('id', employees[key])
        .update({ deleted_at: db.raw('now()') })
  }
  return { regionManager, facilityManager, elsewhere, employees }
}

export async function removeStaffUnits(employees: Record<string, number>) {
  const ids = Object.values(employees)
  await db.from('staff_leaves').whereIn('employee', ids).delete()
  await db.from('staff_files').whereIn('id', ids).delete()
}
