import { recordMutation, type Listener } from 'adula'
import { submittedOrder } from '#tests/fixtures/modules/orders/public'

/** A trusted system action caused by an authorized submission; never an HTTP entrypoint. */
export const orderSubmitted: Listener = {
  name: 'tasks.create_submission_followup',
  event: 'orders.orders.submitted',
  async handle(event, trx) {
    // The order is read through the orders application's public surface (#236).
    const order = await submittedOrder(trx, Number(event.payload.id))
    if (!order) return
    const actorId = Number(event.payload.actorId)
    const [task] = await trx('tasks')
      .insert({
        title: `متابعة الطلب ${order.number}`,
        order_id: order.id,
        org_unit_id: order.orgUnitId,
        done: false,
        created_by: actorId,
        updated_by: actorId,
      })
      .returning('id')
    await recordMutation(trx, {
      module: 'tasks',
      resource: 'tasks',
      id: task.id,
      actorId,
      action: 'create',
      fields: ['title', 'orderId', 'done'],
    })
  },
}
