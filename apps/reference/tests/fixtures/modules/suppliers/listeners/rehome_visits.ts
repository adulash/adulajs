import type { Listener } from 'adula'
import { adula } from '#services/adula'

/**
 * A trusted system action after an authorized update (#132): when a supplier or a supply
 * category moves unit, the records it decides (visits, and evaluations of a supplier) follow
 * it. rehome moves only the records whose unit that parent decides and is idempotent, so an
 * update that keeps the unit moves nothing.
 */
const follow = (resource: 'suppliers' | 'supply_categories'): Listener => ({
  name: `suppliers.rehome_${resource}_children`,
  event: `suppliers.${resource}.updated`,
  async handle(event, trx) {
    const id = Number(event.payload.id)
    const actorId = Number(event.payload.actorId)
    if (!Number.isSafeInteger(id) || id <= 0) return
    // An event delivered after the parent was deleted, or replayed after restoring a backup
    // without it, has nothing left to move: rehome answers 404 for such a parent, and
    // failing would retry the event forever.
    if (!(await trx(resource).where('id', id).whereNull('deleted_at').first('id'))) return
    await adula().resources.rehome(resource, id, {
      actorId: Number.isSafeInteger(actorId) && actorId > 0 ? actorId : null,
      trx,
      reason: 'suppliers.parent_moved',
    })
  },
})

export const rehomeVisits: Listener[] = [follow('suppliers'), follow('supply_categories')]
