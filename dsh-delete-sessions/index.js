/**
 * Host half of dsh-delete-sessions: deletes Session-owned log artifacts and
 * clears their pin/archive membership. The optional confirmation dialog lives
 * in the Client half; `confirmDelete` is synced to it.
 * @module dsh-delete-sessions
 */
import z from '@deepseek-ai/schemastery'
import {
  artifactDirOf,
  createSerialQueue,
  expandSubagentTargets,
  messageOf,
  removeSessionArtifacts,
  workspaceTargetIds,
} from './lib/delete.js'

/** Host services the deletion routes need before they can answer. */
export const inject = ['connection', 'sessionPersistence', 'workspaceRegistry']

/** Client-visible deletion policy; the Client reads it as a synced volatile field. */
export const Config = z.object({
  confirmDelete: z.boolean().default(false).volatile(),
})

/** Exact authenticated routes below `/api`. */
export const SESSION_ROUTE = '/api/delete-sessions.session'
export const WORKSPACE_ROUTE = '/api/delete-sessions.workspace'

const MAX_ID_LENGTH = 512
const IDLE_WAIT_MS = 5000

/**
 * Register the two deletion routes.
 * @param ctx - Host context carrying `connection`, `sessionPersistence`, and
 *   `workspaceRegistry`.
 */
export function apply(ctx) {
  const enqueue = createSerialQueue()

  const json = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
  const fail = (status, message) => json(status, { error: message })

  /** Read a JSON body without failing the route on malformed input. */
  async function bodyOf(request) {
    try {
      return await request.json()
    } catch {
      return undefined
    }
  }

  /** One non-empty bounded identity from the request body. */
  function identityOf(body, field) {
    const value = body !== null && typeof body === 'object' ? body[field] : undefined
    if (typeof value !== 'string') return undefined
    const trimmed = value.trim()
    return trimmed.length === 0 || trimmed.length > MAX_ID_LENGTH ? undefined : trimmed
  }

  const liveSessions = () => {
    const sessions = ctx.get('sessions')
    return typeof sessions?.list === 'function' ? sessions.list() : []
  }
  const liveSession = (sessionId) => {
    const sessions = ctx.get('sessions')
    return typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
  }
  const liveAgent = (sessionId) => {
    const agents = ctx.get('agents')
    return typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
  }
  const archivedSet = () => new Set(ctx.workspaceRegistry.archivedSessionIds)

  /** Run a cleanup write whose failure must not block the deletion itself. */
  async function quietly(operation, label) {
    try {
      await operation()
    } catch (error) {
      ctx.logger.warn(`delete-sessions: ${label} failed: ${messageOf(error)}`)
    }
  }

  /** Ask composed providers to stop work on a cold Session. */
  async function stopColdSession(sessionId) {
    try {
      await ctx.parallel('workspace/session-stop', { sessionId })
    } catch (error) {
      ctx.logger.warn(`delete-sessions: stopping session "${sessionId}" failed: ${messageOf(error)}`)
    }
  }

  /** Wait for a stopped Agent's current work to settle, bounded so deletion cannot hang. */
  async function waitForIdle(agent) {
    if (agent === undefined || typeof agent.whenIdle !== 'function') return
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, IDLE_WAIT_MS)
      const settle = () => {
        clearTimeout(timer)
        resolve()
      }
      Promise.resolve(agent.whenIdle()).then(settle, settle)
    })
  }

  /**
   * Delete one Session: hide a live one, clear registry membership, remove the
   * stored artifacts, and remove the row from open pages.
   * @param sessionId - Session to delete.
   */
  async function deleteSession(sessionId) {
    const registry = ctx.workspaceRegistry
    const snapshot = await ctx.sessionPersistence.stat(sessionId)
    const live = liveSession(sessionId) !== undefined
    if (snapshot === undefined && !live) {
      const error = new Error(`session "${sessionId}" was not found in session persistence`)
      error.code = 'DELETE_SESSIONS_NOT_FOUND'
      throw error
    }
    if (live) {
      await registry.unpinSession(sessionId)
      if (!archivedSet().has(sessionId)) await registry.archiveSession(sessionId, { stopActivity: true })
      await waitForIdle(liveAgent(sessionId))
    } else {
      await stopColdSession(sessionId)
      await quietly(() => registry.unpinSession(sessionId), `unpinning "${sessionId}"`)
      await quietly(() => registry.unarchiveSession(sessionId), `unarchiving "${sessionId}"`)
    }

    const dir = artifactDirOf(snapshot)
    if (snapshot !== undefined && dir === undefined) {
      throw new Error(`session "${sessionId}" has no deletable per-session artifact on the mounted storage backend`)
    }
    if (dir !== undefined) await removeSessionArtifacts(dir)

    try {
      ctx.emit('api-session/removed', sessionId)
    } catch (error) {
      ctx.logger.warn(`delete-sessions: announcing removal of "${sessionId}" failed: ${messageOf(error)}`)
    }
  }

  /**
   * Delete the roots and their subagent descendants, isolating per-Session
   * failures so one corrupt log cannot block a Workspace delete.
   * @param roots - directly requested Session ids.
   * @returns deleted ids and per-id failure messages.
   */
  async function deleteTargets(roots) {
    const headers = await ctx.sessionPersistence.list()
      .then(snapshots => snapshots.map(snapshot => snapshot.header))
      .catch(() => [])
    const targets = expandSubagentTargets(roots, headers)
    const deleted = []
    const failed = []
    for (const sessionId of targets) {
      try {
        await deleteSession(sessionId)
        deleted.push(sessionId)
      } catch (error) {
        const message = messageOf(error)
        failed.push({ sessionId, message, code: error?.code === 'DELETE_SESSIONS_NOT_FOUND' ? 'not-found' : 'delete-failed' })
        ctx.logger.warn(`delete-sessions: deleting "${sessionId}" failed: ${message}`)
      }
    }
    return { deleted, failed }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: SESSION_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => enqueue(async () => {
      const sessionId = identityOf(await bodyOf(request), 'sessionId')
      if (sessionId === undefined) return fail(400, 'sessionId is required')
      try {
        const result = await deleteTargets([sessionId])
        if (result.deleted.length === 0) {
          const first = result.failed[0]
          if (first === undefined) return fail(404, `session "${sessionId}" was not found`)
          return first.code === 'not-found'
            ? fail(404, first.message)
            : json(500, { error: first.message, failed: result.failed })
        }
        return json(200, { ok: true, deleted: result.deleted, failed: result.failed })
      } catch (error) {
        return fail(500, messageOf(error))
      }
    }),
  }), 'delete-sessions: single-session route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKSPACE_ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => enqueue(async () => {
      const workspaceId = identityOf(await bodyOf(request), 'workspaceId')
      if (workspaceId === undefined) return fail(400, 'workspaceId is required')
      const workspace = ctx.workspaceRegistry.list().find(candidate => candidate.id === workspaceId)
      if (workspace === undefined) return fail(404, `workspace "${workspaceId}" was not found`)
      try {
        const roots = workspaceTargetIds(workspace, liveSessions())
        const result = roots.length === 0 ? { deleted: [], failed: [] } : await deleteTargets(roots)
        return json(200, { ok: true, ...result })
      } catch (error) {
        return fail(500, messageOf(error))
      }
    }),
  }), 'delete-sessions: workspace route')
}
