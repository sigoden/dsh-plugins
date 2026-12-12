/**
 * Blank-session facts and pruning rules.
 *
 * A Session is blank until its log holds a `turn/start`; a blank Session also
 * has no generated title, so the `@` menu can only label it with its id.
 * Opening a Workspace creates such a Session eagerly, and an abandoned one
 * stays loaded in the Host for the whole process, so `session/disposed` is not
 * an "abandoned" signal: visibility cannot wait for an unload. The host half
 * hides every blank from the candidate source instead, and the startup prune
 * removes the stale ones while every stored Session is cold.
 *
 * This module imports no Harness package so it can be unit-tested alone; the
 * services are passed in.
 * @module dsh-delete-sessions/lib/blank
 */

/** Projection key holding one Session's list metadata (`blank`, `lastPromptAt`). */
export const LIST_METADATA_KEY = 'sessionListMetadata'

/** Projection key holding the generated or renamed title. */
export const TITLE_KEY = 'title'

/** Projection keys the blank checks read from one snapshot. */
export const BLANK_KEYS = [LIST_METADATA_KEY, TITLE_KEY]

/** Default minimum age of a prunable blank Session (24 hours). */
export const DEFAULT_BLANK_MAX_AGE_HOURS = 24

/** Milliseconds in one hour, used by the age rule. */
const HOUR_MS = 60 * 60 * 1000

/**
 * Read the `blank` flag from one projection snapshot.
 * @param snapshot - `sessionProjections` snapshot, live or cached.
 * @returns `true` when the Session never started a turn, `false` when it did,
 *   `undefined` when the unit is absent or the snapshot is unavailable.
 */
export function blankFlagOf(snapshot) {
  const metadata = snapshot?.values?.[LIST_METADATA_KEY]
  if (metadata === null || typeof metadata !== 'object') return undefined
  if (metadata.blank === true) return true
  if (metadata.blank === false) return false
  return undefined
}

/**
 * Read a non-empty title from one projection snapshot.
 * @param snapshot - `sessionProjections` snapshot, live or cached.
 * @returns the trimmed title, or `undefined` when the Session has none.
 */
export function titleOf(snapshot) {
  const title = snapshot?.values?.[TITLE_KEY]
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : undefined
}

/**
 * Read one stored header's blank facts from the projection cache. This is the
 * zero-I/O path: it never opens a Session log.
 * @param projections - the `sessionProjections` service, or undefined.
 * @param header - stored Session header.
 * @returns the blank flag and whether a title exists; both undefined on a miss.
 */
export function cachedBlankFacts(projections, header) {
  if (projections === null || typeof projections !== 'object') return {}
  if (typeof projections.getProjectionsFromCache !== 'function') return {}
  let snapshot
  try {
    snapshot = projections.getProjectionsFromCache(header, BLANK_KEYS)
  } catch {
    return {}
  }
  return { blank: blankFlagOf(snapshot), titled: titleOf(snapshot) !== undefined }
}

/**
 * Ids of stored blank Sessions a startup prune may remove.
 *
 * A candidate must still carry the blank projection (`blank === true`), be
 * older than the age limit, hold no title, and be neither live nor pinned nor
 * archived. An unknown blank flag or a malformed timestamp is never a
 * candidate: the prune only removes Sessions it can prove empty and stale.
 * @param entries - per stored Session facts.
 * @param options - clock and minimum age.
 * @returns unique candidate ids in entry order.
 */
export function selectBlankPruneTargets(entries, options = {}) {
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_BLANK_MAX_AGE_HOURS * HOUR_MS
  const targets = []
  const seen = new Set()
  for (const entry of entries ?? []) {
    const id = entry?.id
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue
    seen.add(id)
    if (entry.live === true) continue
    if (entry.blank !== true) continue
    if (entry.titled === true) continue
    if (entry.pinned === true) continue
    if (entry.archived === true) continue
    const createdAt = entry.createdAt
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) continue
    if (now - createdAt < maxAgeMs) continue
    targets.push(id)
  }
  return targets
}

/**
 * Merge the archived ids with the blank ids into the candidate-hiding set.
 * @param archived - Session ids the Workspace registry records as archived.
 * @param blanks - Session ids currently known to be blank.
 * @returns one set holding every hidden id.
 */
export function hiddenSessionIds(archived, blanks) {
  const hidden = new Set()
  for (const id of archived ?? []) {
    if (typeof id === 'string' && id.length > 0) hidden.add(id)
  }
  for (const id of blanks ?? []) {
    if (typeof id === 'string' && id.length > 0) hidden.add(id)
  }
  return hidden
}

/**
 * Build the incremental blank index the `@` candidate filter reads.
 *
 * A plugin reload replays no lifecycle event, so `hydrate()` seeds the set
 * from the live store and the stored headers; every later
 * `session/created` adds a blank, and the first `turn/start` removes one. The
 * index is the only per-keystroke cost, so it is a set lookup.
 * @param io - the readers the index needs.
 * @param io.liveSessions - returns the Sessions the Host holds in memory.
 * @param io.metadataOf - returns one live Session's list metadata, or undefined.
 * @param io.listRecords - returns the logical Session corpus (`header` records).
 * @param io.projectionsOf - returns the `sessionProjections` service, or undefined.
 * @returns the index operations.
 */
export function createBlankIndex(io = {}) {
  const blank = new Set()

  /** Seed the set from every Session the Host currently holds or has stored. */
  async function hydrate() {
    const live = typeof io.liveSessions === 'function' ? io.liveSessions() : []
    const liveIds = new Set()
    for (const session of live ?? []) {
      const id = session?.id
      if (typeof id !== 'string') continue
      liveIds.add(id)
      const metadata = typeof io.metadataOf === 'function' ? io.metadataOf(session) : undefined
      if (metadata === undefined) continue
      if (metadata.blank === true) blank.add(id)
      else blank.delete(id)
    }
    if (typeof io.listRecords !== 'function') return
    const projections = typeof io.projectionsOf === 'function' ? io.projectionsOf() : undefined
    for (const record of (await io.listRecords()) ?? []) {
      const id = record?.header?.id
      if (typeof id !== 'string' || liveIds.has(id)) continue
      const facts = cachedBlankFacts(projections, record.header)
      if (facts.blank === true) blank.add(id)
      else if (facts.blank === false) blank.delete(id)
    }
  }

  /**
   * Record one newly created Session. A seeded fork inherits a title, so its
   * flag is read instead of assumed.
   * @param session - the newly created live Session.
   */
  function onCreated(session) {
    const id = session?.id
    if (typeof id !== 'string') return
    const metadata = typeof io.metadataOf === 'function' ? io.metadataOf(session) : undefined
    if (metadata?.blank === true) blank.add(id)
    else if (metadata?.blank === false) blank.delete(id)
  }

  /**
   * Retire a Session from the index as soon as it starts its first turn.
   * @param session - the Session that emitted the event.
   * @param event - the committed Session event.
   */
  function onEvent(session, event) {
    if (event?.type !== 'turn/start') return
    if (typeof session?.id === 'string') blank.delete(session.id)
  }

  /**
   * Drop one Session from the index after it was deleted.
   * @param sessionId - the deleted Session id.
   */
  function forget(sessionId) {
    if (typeof sessionId === 'string') blank.delete(sessionId)
  }

  /**
   * The ids the candidate source must hide.
   * @param archived - Session ids the Workspace registry records as archived.
   * @returns archived ids plus every blank id.
   */
  function hiddenIds(archived) {
    return hiddenSessionIds(archived, blank)
  }

  /** @returns a snapshot copy of the blank ids, for tests and diagnostics. */
  function blankIds() {
    return [...blank]
  }

  return { hydrate, onCreated, onEvent, forget, hiddenIds, blankIds }
}

/**
 * Convert a configured age in hours into an age in milliseconds.
 * @param hours - configured hours; anything else falls back to the default.
 * @returns the positive age limit in milliseconds.
 */
export function blankMaxAgeMs(hours) {
  const value = Number.isSafeInteger(hours) && hours > 0 ? hours : DEFAULT_BLANK_MAX_AGE_HOURS
  return value * HOUR_MS
}
