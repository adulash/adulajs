import db from '@adonisjs/lucid/services/db'
import { OrgUnitsAdmin, UsersAdmin, seedModules } from 'adula'
import User from '#models/user'
import { adula } from '#services/adula'

/** The password of the scenario's managers; a demo and test value only. */
export const SCENARIO_PASSWORD = 'integrated-demo-password-1'

export type Scenario = {
  units: { root: number; region: number; khobar: number; dammam: number }
  users: {
    admin: number
    regionalManager: number
    khobarManager: number
    ahmad: number
    saeed: number
  }
  emails: { regionalManager: string; khobarManager: string; ahmad: string }
  employees: { ahmad: number; saeed: number }
  leaves: { ahmad: number; saeed: number }
}

/**
 * The Phase 6 acceptance scenario of the integrated-applications plan, built only through
 * AdulaJS services as an administrator would: a region with two facilities, a regional
 * manager at the region, a facility manager at «الخبر», two employees who are persons
 * without sign-in (ADR 058), and one leave each. `tag` keeps codes and e-mails unique.
 */
export async function seedScenario(adminId: number, tag: string): Promise<Scenario> {
  const knex = db.connection().getWriteClient()
  const runtime = adula()
  await seedModules(knex, runtime.registry, adminId)
  const units = new OrgUnitsAdmin(knex, runtime.registry)
  const users = new UsersAdmin(knex)
  const existingRoot = await knex('org_units').whereNull('parent_id').first('id')
  const createdRoot = existingRoot
    ? undefined
    : await units.create(adminId, { parentId: null, name: 'الشركة', type: 'root' })
  const root = existingRoot?.id ?? createdRoot!.id
  // The administrator belongs to the company, as the installer makes it: a user field accepts
  // only persons inside the saving user's organization scope (eligibleUsers).
  const adminInRoot = await knex('user_org_units')
    .where({ user_id: adminId, org_unit_id: Number(root) })
    .first('user_id')
  if (!adminInRoot) await users.assignOrgUnit(adminId, adminId, Number(root))
  const region = await units.create(adminId, {
    parentId: Number(root),
    name: `المنطقة الشرقية ${tag}`,
    type: 'region',
    code: `EST${tag}`,
  })
  const khobar = await units.create(adminId, {
    parentId: region.id,
    name: `منشأة الخبر ${tag}`,
    type: 'facility',
    code: `KHB${tag}`,
  })
  const dammam = await units.create(adminId, {
    parentId: region.id,
    name: `منشأة الدمام ${tag}`,
    type: 'facility',
    code: `DMM${tag}`,
  })
  const role = async (key: string) => {
    const row = await knex('roles').where('key', key).first('id')
    return Number(row.id)
  }
  const emails = {
    regionalManager: `regional-${tag}@example.test`.toLowerCase(),
    khobarManager: `khobar-${tag}@example.test`.toLowerCase(),
    ahmad: `ahmad-${tag}@example.test`.toLowerCase(),
  }
  const regional = await User.create({
    email: emails.regionalManager,
    password: SCENARIO_PASSWORD,
    fullName: 'مدير المنطقة الشرقية',
  })
  const khobarManager = await User.create({
    email: emails.khobarManager,
    password: SCENARIO_PASSWORD,
    fullName: 'مدير منشأة الخبر',
  })
  await users.assignOrgUnit(adminId, regional.id, region.id)
  await users.assignRole(adminId, regional.id, await role('regional_manager'), region.id)
  await users.assignOrgUnit(adminId, khobarManager.id, khobar.id)
  await users.assignRole(adminId, khobarManager.id, await role('facility_manager'), khobar.id)
  // Employees are persons whose sign-in the administrator did not enable (ADR 058).
  const ahmad = await users.createPerson(adminId, { fullName: 'أحمد الخبر', email: emails.ahmad })
  const saeed = await users.createPerson(adminId, { fullName: 'سعيد الدمام' })
  await users.assignOrgUnit(adminId, ahmad, khobar.id)
  await users.assignOrgUnit(adminId, saeed, dammam.id)
  const admin = await runtime.actors.load(adminId)
  const employee = async (person: number, no: string, facility: number) => {
    const saved = await runtime.resources.save('employees', admin, {
      person,
      employeeNo: `${no}-${tag}`,
      jobTitle: 'فني تشغيل',
      facility,
      hiredOn: '2024-01-01',
    })
    return Number(saved.id)
  }
  const employees = {
    ahmad: await employee(ahmad, 'E1', khobar.id),
    saeed: await employee(saeed, 'E2', dammam.id),
  }
  const today = new Date().toISOString().slice(0, 10)
  const leave = async (employeeId: number, status: string) => {
    const saved = await runtime.resources.save('leaves', admin, {
      employee: employeeId,
      startsOn: today,
      endsOn: today,
      kind: 'annual',
      status,
    })
    return Number(saved.id)
  }
  return {
    units: { root: Number(root), region: region.id, khobar: khobar.id, dammam: dammam.id },
    users: {
      admin: adminId,
      regionalManager: regional.id,
      khobarManager: khobarManager.id,
      ahmad,
      saeed,
    },
    emails,
    employees,
    leaves: {
      ahmad: await leave(employees.ahmad, 'approved'),
      saeed: await leave(employees.saeed, 'approved'),
    },
  }
}
