import type { Listener } from 'adula'

/** The transaction a listener receives. */
type Transaction = Parameters<Listener['handle']>[1]

/**
 * What the orders application offers the other applications (#236). They import this file
 * only; they never query the orders tables. Each value states who may read it: a system read
 * like this one is for listeners and module services after the event's own authorization.
 */

/** A submitted order as a follow-up needs it, or undefined while it is missing or not submitted. */
export async function submittedOrder(trx: Transaction, id: number) {
  const order = await trx('orders')
    .where('id', id)
    .whereNull('deleted_at')
    .where('doc_status', 1)
    .first('id', 'number', 'org_unit_id')
  return order
    ? { id: Number(order.id), number: String(order.number), orgUnitId: Number(order.org_unit_id) }
    : undefined
}
