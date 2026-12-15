import { test } from '@japa/runner'
import {
  ResourceRegistry,
  ResourceService,
  createResourceTable,
  defineResource,
  resourceSchema,
  type Actor,
  type Module,
} from '../index.js'
import { resourceSnapshot } from '../src/commands/snapshot.js'
import { admin, db, setup } from './helpers.js'
import { failure } from './helpers/failure.js'
import { addUserProfileColumns } from './helpers/actors.js'

const label = (ar: string) => ({ ar })
/** ADR 058 §7's example: the job data an application keeps about a person. */
const staffProfiles = defineResource({
  name: 'staff_profiles',
  label: label('الملف الوظيفي'),
  recordLabel: label('ملف وظيفي'),
  scoped: false,
  personProfile: true,
  fields: {
    licenseNo: { type: 'string', label: label('رقم الترخيص') },
    jobTitle: { type: 'string', label: label('المسمى الوظيفي') },
  },
  list: ['jobTitle'],
  form: ['licenseNo', 'jobTitle'],
  show: ['licenseNo', 'jobTitle'],
  actions: ['view', 'create', 'update', 'delete'],
})
const people: Module = {
  name: 'people',
  label: label('الموظفون'),
  dependsOn: [],
  resources: [staffProfiles],
}
const registry = new ResourceRegistry().register([people])
const service = new ResourceService(db, registry)
const profileOf = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({
    name: 'other_profiles',
    label: label('ملف آخر'),
    scoped: false,
    personProfile: true,
    fields,
    list: [],
    form: [],
    show: [],
    actions: ['view'],
    ...extra,
  }) as Parameters<typeof defineResource>[0]

test.group('Person profiles (ADR 058 §7)', (group) => {
  group.setup(async () => {
    await setup()
    await addUserProfileColumns()
    await db('users').insert({ id: 3, email: 'nurse@example.test' })
    // A user field chooses among members of the actor's units.
    await db('user_org_units').insert([
      { user_id: 2, org_unit_id: 1 },
      { user_id: 3, org_unit_id: 1 },
    ])
    await createResourceTable(db, staffProfiles)
  })

  test('a person profile gets a required person first and refuses identity keys', ({ assert }) => {
    assert.deepInclude(staffProfiles.fields.person, { type: 'user', required: true })
    assert.equal(staffProfiles.form[0], 'person')
    assert.equal(staffProfiles.list[0], 'person')
    assert.equal(staffProfiles.show[0], 'person')
    for (const key of ['name', 'fullName', 'email', 'password', 'phone', 'disabledAt', 'EMAIL'])
      assert.throws(
        () => defineResource(profileOf({ [key]: { type: 'string', label: label('هوية') } })),
        /E_PROFILE_IDENTITY_FIELD/
      )
    // Another concept takes another key.
    defineResource(profileOf({ workEmail: { type: 'email', label: label('بريد العمل') } }))
    assert.throws(
      () => defineResource(profileOf({ person: { type: 'string', label: label('الشخص') } })),
      /required user field/
    )
    assert.throws(
      () => defineResource(profileOf({}, { scoped: true, orgUnitProfile: {} })),
      /not both/
    )
    assert.deepEqual(
      registry.personProfiles().map((resource) => resource.name),
      ['staff_profiles']
    )
    assert.isTrue(resourceSnapshot(staffProfiles).personProfile)
    assert.include(
      resourceSchema(staffProfiles).unique.map((index) => index.name),
      'staff_profiles_person_active_unique'
    )
  })

  test('one live profile per person, the person fixed after create', async ({ assert }) => {
    const profile = await service.save('staff_profiles', admin, {
      person: 2,
      licenseNo: 'L-1',
      jobTitle: 'ممرض',
    })
    const second = await failure(() =>
      service.save('staff_profiles', admin, { person: 2, jobTitle: 'ثانٍ' })
    )
    assert.equal(second.status, 409)
    assert.equal(second.code, 'E_DUPLICATE')
    const moved = await failure(() =>
      service.save('staff_profiles', admin, { person: 3 }, Number(profile.id))
    )
    assert.equal(moved.status, 422)
    assert.equal(moved.code, 'E_PROFILE_PERSON_FIXED')
    await service.save('staff_profiles', admin, { jobTitle: 'ممرض أول' }, Number(profile.id))
    // A deleted profile frees the person for a new one.
    await service.transition('staff_profiles', Number(profile.id), admin, 'delete')
    const again = await service.save('staff_profiles', admin, { person: 2, jobTitle: 'ممرض' })
    assert.equal(again.person, 2)
    const editor = await service.editor('staff_profiles', admin, Number(again.id))
    assert.isTrue(editor.personFixed)
  })

  test('the person page reads only the profiles the reader may view', async ({ assert }) => {
    const forAdmin = await service.personProfiles(2, admin)
    assert.lengthOf(forAdmin, 1)
    assert.equal(forAdmin[0].resource, 'staff_profiles')
    assert.equal(forAdmin[0].profile?.data.jobTitle, 'ممرض')
    assert.isFalse(forAdmin[0].canCreate)
    const missing = await service.personProfiles(3, admin)
    assert.isNull(missing[0].profile)
    assert.isTrue(missing[0].canCreate)
    const reader: Actor = {
      id: 3,
      orgPaths: [],
      permissionLevel: 0,
      rules: [{ subject: 'staff_profiles', action: 'view', conditions: { jobTitle: 'مدير' } }],
    }
    // A profile the reader may not view is shown like a missing one, without create.
    const hidden = await service.personProfiles(2, reader)
    assert.isNull(hidden[0].profile)
    assert.isFalse(hidden[0].canCreate)
    // A reader without the resource has no tab at all.
    assert.lengthOf(await service.personProfiles(2, { ...reader, rules: [] }), 0)
    const nobody = await failure(() => service.personProfiles(999, admin))
    assert.equal(nobody.status, 404)
  })
})
