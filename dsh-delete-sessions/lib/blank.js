/**
 * Blank-session facts and the incremental index the `@` candidate filter reads.
 *
 * A Session is blank until its log holds a `turn/start`; a blank Session also
 * has no generated title, so the `@` menu can only label it with its id.
 * Opening a Workspace creates such a Session eagerly and reuses it across
 * visits, so a blank is a draft the user may still return to. An abandoned one
 * stays loaded in the Host for the whole process, so `session/disposed` is not
 * an "abandoned" signal: the host half hides every blank from the candidate
 * source instead, and never deletes one by itself.
 *
 * This module imports no Harness package so it can be unit-tested alone; the
 * services are passed in.
 * @module dsh-delete-sessions/lib/blank
 */

/** Projection key holding one Session's list metadata (`blank`, `lastPromptAt`). */
export const LIST_METADATA_KEY = 'sessionListMetadata'

/** Projection keys the blank checks read from one snapshot. */
export const BLANK_KEYS = [LIST_METADATA_KEY]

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
 * Read one stored header's blank facts from the projection cache. This is the
 * zero-I/O path: it never opens a Session log.
 * @param projections - the `sessionProjections` service, or undefined.
 * @param header - stored Session header.
 * @returns the blank flag, or `undefined` when the cache cannot answer.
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
  return { blank: blankFlagOf(snapshot) }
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
