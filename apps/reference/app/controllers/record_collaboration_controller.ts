import type { HttpContext } from '@adonisjs/core/http'
import { AdulaError, type Actor } from 'adula'
import { adula, requestActor } from '#services/adula'
import { positiveId } from '#controllers/admin/support'

/** Comments, mentions, followers and tags around a record; AdulaJS re-authorizes the record. */
export default class RecordCollaborationController {
  async show(ctx: HttpContext) {
    return this.#run(ctx, (actor, resource, id) => adula().collaboration.state(resource, id, actor))
  }

  /** Older comments, a page at a time: `before` is the previous page's cursor (#123). */
  async comments(ctx: HttpContext) {
    return this.#run(ctx, (actor, resource, id) =>
      adula().collaboration.comments(resource, id, actor, {
        before: ctx.request.input('before'),
        limit: ctx.request.input('limit'),
      })
    )
  }

  /** Readers of the record to mention or assign: ten by default, `limit` up to 25 (#124). */
  async mentions(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) => ({
      data: await adula().collaboration.mentionCandidates(
        resource,
        id,
        actor,
        String(ctx.request.input('search') ?? ''),
        { limit: ctx.request.input('limit') }
      ),
    }))
  }

  async comment(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) =>
      ctx.response.created({
        data: await adula().collaboration.comment(resource, id, actor, {
          body: ctx.request.input('body'),
          mentions: ctx.request.input('mentions'),
          // Absent follows the record unless the author unfollowed it; false leaves it (#126).
          follow: ctx.request.input('follow'),
        }),
      })
    )
  }

  async editComment(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) => {
      await adula().collaboration.editComment(
        resource,
        id,
        ctx.params.comment,
        actor,
        ctx.request.input('body'),
        // Absent keeps the comment's mentions; a list replaces them (#125).
        { mentions: ctx.request.input('mentions') }
      )
      return { data: true }
    })
  }

  async deleteComment(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) => {
      await adula().collaboration.deleteComment(resource, id, ctx.params.comment, actor)
      return { data: true }
    })
  }

  async follow(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) => {
      // `level` (`all` or `mentions`) chooses how much reaches the follower (#126);
      // `following: false` unfollows explicitly.
      const level = ctx.request.input('level')
      await adula().collaboration.follow(
        resource,
        id,
        actor,
        level === undefined || level === null ? ctx.request.input('following') === true : level
      )
      return { data: true }
    })
  }

  async tags(ctx: HttpContext) {
    return this.#run(ctx, async (actor, resource, id) => ({
      data: await adula().collaboration.setTags(resource, id, actor, ctx.request.input('tags')),
    }))
  }

  async tagOptions(ctx: HttpContext) {
    try {
      const actor = await requestActor(ctx)
      adula().registry.get(ctx.params.resource)
      return { data: await adula().collaboration.tagOptions(ctx.params.resource, actor) }
    } catch (error) {
      return this.#error(ctx, error)
    }
  }

  async #run(
    ctx: HttpContext,
    action: (actor: Actor, resource: string, id: number) => Promise<unknown>
  ) {
    try {
      const actor = await requestActor(ctx)
      return await action(actor, ctx.params.resource, positiveId(ctx.params.id))
    } catch (error) {
      return this.#error(ctx, error)
    }
  }

  #error(ctx: HttpContext, error: unknown) {
    if (error instanceof AdulaError)
      return ctx.response
        .status(error.status)
        .send({ error: { code: error.code, message: error.message } })
    if (error instanceof Error && error.message.startsWith('Unknown resource'))
      return ctx.response.notFound({ error: { code: 'E_NOT_FOUND', message: 'الكيان غير موجود' } })
    throw error
  }
}
