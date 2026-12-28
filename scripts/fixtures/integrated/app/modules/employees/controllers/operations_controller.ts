import type { HttpContext } from '@adonisjs/core/http'
import { AdulaError, buildAbility } from 'adula'
import { adula, requestActor } from '#services/adula'

/**
 * «التشغيل», the designed page of the employees application (decision ladder rungs 1 and
 * 3, docs/domain-model.md): the employees the viewer may see, grouped by facility. It
 * stores nothing; the records come from ResourceService.list, so a facility manager sees
 * only the facility the role is assigned at (ADR 064). «في إجازة» is computed from the
 * approved leaves that cover today and that the viewer may read (rung 1): no employee
 * column stores it. A facility manager's rules carry conditions (`$role.unit`), and ADR 032
 * keeps sorting and filtering by field closed for such an actor (`canQueryField`), so the
 * lists are read in their default order and ordered and narrowed here.
 */
export default class OperationsController {
  async index(ctx: HttpContext) {
    const actor = await requestActor(ctx)
    try {
      const employees = await adula().resources.list('employees', actor, { limit: 100 })
      employees.data.sort((a, b) =>
        String(a.employeeNo ?? '').localeCompare(String(b.employeeNo ?? ''))
      )
      const today = new Date().toISOString().slice(0, 10)
      const onLeave: Record<string, string> = {}
      const runtime = adula()
      if (buildAbility(actor.rules, runtime.registry.all()).can('view', 'leaves')) {
        const leaves = await runtime.resources.list('leaves', actor, { limit: 100 })
        for (const leave of leaves.data)
          if (
            leave.status === 'approved' &&
            String(leave.startsOn) <= today &&
            today <= String(leave.endsOn)
          )
            onLeave[String(leave.employee)] = String(leave.endsOn)
      }
      return ctx.inertia.render('employees/operations', { employees, onLeave })
    } catch (error) {
      if (error instanceof AdulaError)
        return ctx.response
          .status(error.status)
          .send({ error: { code: error.code, message: error.message } })
      throw error
    }
  }
}
