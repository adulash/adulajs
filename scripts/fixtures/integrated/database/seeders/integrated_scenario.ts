import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import { seedScenario } from '#tests/integrated/scenario'

/**
 * The Phase 6 acceptance scenario for the live demonstration (docs/acceptance-demo.md):
 * `node ace db:seed --files database/seeders/integrated_scenario.ts`. It acts as the
 * installed administrator, the deployment-wide holder of `manage all`.
 */
export default class extends BaseSeeder {
  async run() {
    const admin = await db
      .from('user_roles as ur')
      .join('role_rules as rr', 'rr.role_id', 'ur.role_id')
      .whereNull('ur.org_unit_id')
      .where({ 'rr.subject': 'all', 'rr.action': 'manage' })
      .orderBy('ur.user_id')
      .select('ur.user_id')
      .first()
    if (!admin) throw new Error('Install the system first: no administrator was found')
    const scenario = await seedScenario(Number(admin.user_id), 'DEMO')
    console.log(`SCENARIO ${JSON.stringify(scenario)}`)
  }
}
