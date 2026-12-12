/**
 * Host half of dsh-delete-sessions: deletes Session-owned log artifacts and
 * their projection-cache record, clears their pin/archive membership, and hides
 * them from the `@` menu. The optional confirmation dialog lives in the Client
 * half; `confirmDelete` is synced to it.
 * @module dsh-delete-sessions
 */
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_BLANK_MAX_AGE_HOURS,
  blankMaxAgeMs,
  cachedBlankFacts,
  createBlankIndex,
  selectBlankPruneTargets,
} from './lib/blank.js'
import {
  artifactDirOf,
  createSerialQueue,
  expandSubagentTargets,
  installCandidateFilter,
  knownProjectionIds,
  messageOf,
  projectionCacheTable,
  purgeProjectionRecord,
  removeSessionArtifacts,
  sweepProjectionRecords,
  workspaceTargetIds,
} from './lib/delete.js'

/** Host services the deletion routes need before they can answer. */
export const inject = ['connection', 'sessionPersistence', 'workspaceRegistry']

/**
 * Editable plugin configuration. Every field is volatile, so the plugin's page
 * in the Plugins manager can write it into the profile and the running row
 * picks it up without a restart; the Client also receives `confirmDelete` as a
 * synced value. Field labels and hints live in the Client dictionaries.
 */
export const Config = z.object({
  confirmDelete: z.boolean().default(true)
    .description('Show a confirmation dialog before a session or workspace delete.')
    .volatile(),
  pruneBlankSessions: z.boolean().default(true)
    .description('Remove stored blank Sessions older than blankSessionMaxAgeHours at startup.')
    .volatile(),
  blankSessionMaxAgeHours: z.natural().min(1).default(DEFAULT_BLANK_MAX_AGE_HOURS)
    .description('Minimum age of a blank Session the startup prune may remove.')
    .volatile(),
})

/**
 * Read one volatile Config field, falling back to the schema default when the
 * resolved config carries a plain value or no reference at all.
 * @param config - resolved plugin configuration.
 * @param field - Config field name.
 * @param fallback - value used when the field is absent.
 * @returns the current value.
 */
function settingOf(config, field, fallback) {
  const value = config?.[field]
  if (typeof value?.get === 'function') return value.get() ?? fallback
  return value ?? fallback
}

/** Exact authenticated routes below `/api`. */
export const SESSION_ROUTE = '/api/delete-sessions.session'
export const WORKSPACE_ROUTE = '/api/delete-sessions.workspace'

const MAX_ID_LENGTH = 512
const IDLE_WAIT_MS = 5000
/** Delay before the startup orphan sweep, so it never competes with Host boot. */
const SWEEP_DELAY_MS = 1000
/** Retry interval when another plugin has not declared the projection store yet. */
const SWEEP_RETRY_MS = 2000
/** Bounded retries, so a profile without the store settles into a no-op quickly. */
const SWEEP_ATTEMPTS = 5
/** Delay before the startup blank prune, after the Host has settled its own boot. */
const PRUNE_DELAY_MS = 2000

/**
 * Register the two deletion routes, hide blank Sessions from the `@` menu, and
 * prune stale blank Sessions once per start.
 * @param ctx - Host context carrying `connection`, `sessionPersistence`, and
 *   `workspaceRegistry`; `sessionQuery` and `sessionProjections` are read
 *   optionally for the blank checks.
 * @param config - resolved plugin configuration.
 */
export function apply(ctx, config = {}) {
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
  const projectionTable = () => projectionCacheTable(ctx.get('storageDomain'))

  /** List metadata of one live Session, or undefined without the query service. */
  function metadataOf(session) {
    try {
      const query = ctx.get('sessionQuery')
      return typeof query?.getListMetadata === 'function' ? query.getListMetadata(session) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Sessions known to hold no `turn/start` yet. Workspace selection creates
   * them eagerly and an abandoned one stays live in the Host, so the set is
   * maintained from lifecycle events instead of waiting for an unload.
   */
  const blankIndex = createBlankIndex({
    liveSessions,
    metadataOf,
    listRecords: async () => {
      const query = ctx.get('sessionQuery')
      return typeof query?.listSessions === 'function' ? await query.listSessions() : []
    },
    projectionsOf: () => ctx.get('sessionProjections'),
  })

  ctx.on('session/created', session => blankIndex.onCreated(session))
  ctx.on('session/event', (session, event) => blankIndex.onEvent(session, event))

  /** Both ids the `@` candidate source must drop: archived Sessions and blanks. */
  const hiddenCandidateIds = () => blankIndex.hiddenIds(ctx.workspaceRegistry.archivedSessionIds)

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

  /**
   * Drop one Session's persisted projection checkpoint. The record is a cache
   * the next read refolds from the log, so a missing store, a missing record,
   * or a failing backend must never block the deletion itself.
   * @param sessionId - Session whose record is purged.
   */
  async function purgeProjection(sessionId) {
    const table = projectionTable()
    if (table === undefined) return
    await quietly(() => purgeProjectionRecord(table, sessionId), `purging the projection cache of "${sessionId}"`)
  }

  /**
   * Remove projection-cache records that name no persisted Session. A Session
   * that is deleted while still loaded into the Host is checkpointed again when
   * it detaches, so this sweep is what makes the next start converge; it also
   * collects records left behind by earlier releases and by abrupt exits.
   * @param attempt - zero-based run number; a store that is not declared yet is
   *   retried, because the plugin that owns it may still be loading.
   */
  async function sweepProjectionCache(attempt) {
    const table = projectionTable()
    if (table === undefined) {
      if (attempt + 1 < SWEEP_ATTEMPTS) scheduleSweep(attempt + 1, SWEEP_RETRY_MS)
      return
    }
    // A failed listing must never be read as "no Session exists": that would
    // sweep every record.
    let snapshots
    try {
      snapshots = await ctx.sessionPersistence.list()
    } catch (error) {
      ctx.logger.warn(`delete-sessions: listing sessions for the projection sweep failed: ${messageOf(error)}`)
      return
    }
    const known = knownProjectionIds(snapshots, liveSessions())
    try {
      const removed = await sweepProjectionRecords(table, known)
      if (removed > 0) ctx.logger.info(`delete-sessions: purged ${removed} orphaned projection record(s)`)
    } catch (error) {
      ctx.logger.warn(`delete-sessions: purging orphaned projection record(s) failed: ${messageOf(error)}`)
    }
  }

  let sweepTimer

  /** Arm one sweep run; the last armed timer is the one an unload cancels. */
  function scheduleSweep(attempt, delay) {
    sweepTimer = setTimeout(() => {
      sweepTimer = undefined
      enqueue(() => sweepProjectionCache(attempt)).catch((error) => {
        ctx.logger.warn(`delete-sessions: projection-cache sweep failed: ${messageOf(error)}`)
      })
    }, delay)
    sweepTimer.unref?.()
  }

  /**
   * Remove stored blank Sessions older than the configured age.
   *
   * This runs once, shortly after boot, because that is the moment every
   * stored Session is cold: a blank stays loaded in the Host for the whole
   * process, and deleting a live one would be undone by its detach checkpoint.
   * The age limit keeps a blank the user may still return to type into, and
   * only provably empty Sessions are candidates: the cache must report the
   * Session as blank, it must hold no title, and it must be neither live, nor
   * pinned, nor archived.
   */
  async function pruneBlankSessions() {
    if (settingOf(config, 'pruneBlankSessions', true) === false) return
    const projections = ctx.get('sessionProjections')
    if (projections === undefined) {
      ctx.logger.warn('delete-sessions: blank pruning skipped: sessionProjections is unavailable')
      return
    }
    let snapshots
    try {
      snapshots = await ctx.sessionPersistence.list()
    } catch (error) {
      ctx.logger.warn(`delete-sessions: listing sessions for blank pruning failed: ${messageOf(error)}`)
      return
    }
    const live = new Set(liveSessions().map(session => session?.id))
    const archived = archivedSet()
    const pinned = new Set(Array.isArray(ctx.workspaceRegistry.pinnedSessionIds)
      ? ctx.workspaceRegistry.pinnedSessionIds
      : [])
    const entries = snapshots.map((snapshot) => {
      const header = snapshot?.header ?? {}
      const facts = cachedBlankFacts(projections, header)
      return {
        id: header.id,
        createdAt: header.createdAt,
        blank: facts.blank,
        titled: facts.titled === true,
        live: live.has(header.id),
        archived: archived.has(header.id),
        pinned: pinned.has(header.id),
      }
    })
    const targets = selectBlankPruneTargets(entries, {
      now: Date.now(),
      maxAgeMs: blankMaxAgeMs(settingOf(config, 'blankSessionMaxAgeHours', DEFAULT_BLANK_MAX_AGE_HOURS)),
    })
    if (targets.length === 0) return
    let removed = 0
    for (const sessionId of targets) {
      // A Session the client restored in the meantime is in use again.
      if (liveSession(sessionId) !== undefined) continue
      try {
        await deleteSession(sessionId)
        removed += 1
      } catch (error) {
        ctx.logger.warn(`delete-sessions: pruning blank "${sessionId}" failed: ${messageOf(error)}`)
      }
    }
    if (removed > 0) ctx.logger.info(`delete-sessions: pruned ${removed} abandoned blank session(s)`)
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
    await purgeProjection(sessionId)
    blankIndex.forget(sessionId)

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

  ctx.effect(() => {
    scheduleSweep(0, SWEEP_DELAY_MS)
    return () => {
      if (sweepTimer === undefined) return
      clearTimeout(sweepTimer)
      sweepTimer = undefined
    }
  }, 'delete-sessions: projection-cache sweep')

  // The `@` menu asks `sessionReferenceResolver`, whose corpus merges persisted
  // logs with the Sessions this Host still holds in memory. A deleted Session
  // that was loaded before its artifacts went away survives in that corpus, so
  // the resolver's own candidate source is wrapped to drop the ids the host
  // half records as hidden: deleted, archived, and blank Sessions. A blank
  // Session is created whenever a Workspace is opened, and abandoning it does
  // not unload it, so hiding is what keeps it out of `@` without timing rules.
  ctx.inject(['sessionReferenceResolver'], (resolverCtx) => {
    const resolver = resolverCtx.get('sessionReferenceResolver')
    const { installed, restore } = installCandidateFilter(
      resolver,
      hiddenCandidateIds,
    )
    if (!installed) {
      ctx.logger.warn('delete-sessions: deleted sessions and blank sessions may still appear in the @ menu')
      return
    }
    resolverCtx.effect(() => () => { restore() }, 'delete-sessions: @ candidate filter')
  })

  // Seed the blank index once the Session query is composed. A reload replays
  // no lifecycle event, so it reads the live store and the stored headers; the
  // prune waits for the Host to settle its boot before it touches persistence.
  ctx.inject(['sessionQuery'], () => {
    void blankIndex.hydrate().catch((error) => {
      ctx.logger.warn(`delete-sessions: seeding blank sessions failed: ${messageOf(error)}`)
    })
  })
  // The prune is always armed; `pruneBlankSessions` is volatile and read when it
  // runs, so switching it off in the plugin page takes effect at the next start
  // without touching this schedule.
  let pruneTimer
  ctx.effect(() => {
    pruneTimer = setTimeout(() => {
      pruneTimer = undefined
      enqueue(() => pruneBlankSessions()).catch((error) => {
        ctx.logger.warn(`delete-sessions: blank pruning failed: ${messageOf(error)}`)
      })
    }, PRUNE_DELAY_MS)
    pruneTimer.unref?.()
    return () => {
      if (pruneTimer === undefined) return
      clearTimeout(pruneTimer)
      pruneTimer = undefined
    }
  }, 'delete-sessions: blank-session prune')
}
