/**
 * Headless deletion helpers: stored-artifact removal, derived-store lookup,
 * target expansion, and serialized execution. The module imports only Node
 * builtins so it can be unit-tested without a running Harness; service objects
 * are passed in and never imported.
 * @module dsh-delete-sessions/lib/delete
 */
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/**
 * One canonical JSONL generation of a Session log (`session.v4.jsonl.zstd`)
 * or the raw form (`session.jsonl`). The escaped session id never becomes part
 * of a file name, so the pattern deliberately stays narrow.
 */
export const SESSION_LOG_PATTERN = /^session(?:\.[0-9A-Za-z._-]+)?\.jsonl(?:\.zstd)?$/

/** Ownership lease file kept inside the Session-owned directory. */
export const SESSION_LOCK_FILE = 'session.lock'

/** Storage domain holding one projection checkpoint per Session. */
export const PROJECTION_CACHE_DOMAIN = 'session_projcache'

/** Table of the projection-cache domain, keyed by Session id. */
export const PROJECTION_CACHE_TABLE = 'sessions'

/**
 * Resolve the Session-owned directory from a persistence snapshot's location.
 * @param snapshot - `sessionPersistence.stat()` result, possibly undefined.
 * @returns the directory holding every stored generation, or undefined when
 *   the snapshot carries no per-Session artifact.
 */
export function artifactDirOf(snapshot) {
  const location = snapshot?.location
  if (location === null || typeof location !== 'object') return undefined
  if (location.kind !== 'jsonl') return undefined
  if (typeof location.path !== 'string' || location.path.length === 0) return undefined
  return dirname(location.path)
}

/**
 * Whether one directory entry is a Session store artifact this plugin owns.
 * @param name - directory entry name.
 * @returns true for a log generation or the ownership lock.
 */
export function isSessionArtifact(name) {
  return name === SESSION_LOCK_FILE || SESSION_LOG_PATTERN.test(name)
}

/**
 * Resolve the projection-cache table from the optional `storageDomain`
 * service. The table is a keyed store, so its records are addressed by Session
 * id; the files a backend writes for them are an implementation detail and
 * must never be matched by name.
 * @param storageDomain - the `storageDomain` service, or undefined when the
 *   profile does not compose one.
 * @returns the `sessions` table, or undefined when it is unavailable.
 */
export function projectionCacheTable(storageDomain) {
  try {
    if (storageDomain === null || typeof storageDomain !== 'object') return undefined
    if (typeof storageDomain.get !== 'function') return undefined
    const domain = storageDomain.get(PROJECTION_CACHE_DOMAIN)
    if (domain === null || typeof domain !== 'object') return undefined
    if (typeof domain.table !== 'function') return undefined
    const table = domain.table(PROJECTION_CACHE_TABLE)
    if (table === null || typeof table !== 'object') return undefined
    if (typeof table.delete !== 'function') return undefined
    return table
  } catch {
    return undefined
  }
}

/**
 * Projection-cache keys that name no Session this Host can still load.
 * @param keys - record keys read from the table.
 * @param known - Session ids that still have persistence or are live.
 * @returns the keys safe to drop, in table order.
 */
export function orphanProjectionKeys(keys, known) {
  const keep = known instanceof Set ? known : new Set(known ?? [])
  const orphans = []
  for (const key of keys ?? []) {
    if (typeof key !== 'string' || key.length === 0) continue
    if (!keep.has(key)) orphans.push(key)
  }
  return orphans
}

/**
 * Session ids the Host can still load: every persisted header plus every live
 * Session. A live Session without a persisted snapshot yet (a blank draft) must
 * keep its record too, which is why the live list is part of the answer.
 * @param snapshots - `sessionPersistence.list()` results.
 * @param liveSessions - currently attached Session objects.
 * @returns the known ids.
 */
export function knownProjectionIds(snapshots, liveSessions) {
  const known = new Set()
  for (const snapshot of snapshots ?? []) {
    const id = snapshot?.header?.id
    if (typeof id === 'string' && id.length > 0) known.add(id)
  }
  for (const session of liveSessions ?? []) {
    const id = session?.id
    if (typeof id === 'string' && id.length > 0) known.add(id)
  }
  return known
}

/**
 * Delete one Session's projection-cache record.
 * @param table - the `session_projcache` `sessions` table, or undefined.
 * @param sessionId - Session whose record is dropped.
 * @returns whether the record existed; false when there is no table.
 */
export async function purgeProjectionRecord(table, sessionId) {
  if (table === undefined) return false
  return await table.delete(sessionId)
}

/**
 * Drop every projection-cache record whose Session id is not in `known`.
 * @param table - the `session_projcache` `sessions` table, or undefined.
 * @param known - Session ids that must keep their record.
 * @returns the number of records removed.
 */
export async function sweepProjectionRecords(table, known) {
  if (table === undefined) return 0
  const orphans = orphanProjectionKeys([...table.keys()], known)
  if (orphans.length === 0) return 0
  if (typeof table.deleteMany === 'function') return await table.deleteMany(orphans)
  const hits = await Promise.all(orphans.map(key => table.delete(key)))
  return hits.filter(Boolean).length
}

/**
 * Delete one Session's stored artifacts without touching anything else in the
 * directory. Refuses symlinked and non-directory targets, removes only known
 * log generations and the lock, then removes the directory when it is empty.
 * @param dir - Session-owned directory resolved from the persistence location.
 * @param options - optional injected filesystem operations for tests.
 * @returns counts of unlinked files and whether the directory was absent.
 */
export async function removeSessionArtifacts(dir, options = {}) {
  const io = { lstat, readdir, unlink, rmdir, ...(options.io ?? {}) }
  if (typeof dir !== 'string' || dir.length === 0) throw new Error('missing session artifact directory')
  const name = basename(dir)
  if (dirname(dir) === dir || (name.startsWith('--') && name.endsWith('--'))) {
    throw new Error(`refusing to delete a non-session directory: ${dir}`)
  }
  let info
  try {
    info = await io.lstat(dir)
  } catch (error) {
    if (error?.code === 'ENOENT') return { removed: 0, missing: true }
    throw error
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`refusing to delete an unexpected session artifact path: ${dir}`)
  }
  let removed = 0
  for (const entry of await io.readdir(dir, { withFileTypes: true })) {
    if (!isSessionArtifact(entry.name)) continue
    if (!entry.isFile() && !entry.isSymbolicLink()) continue
    await io.unlink(join(dir, entry.name))
    removed += 1
  }
  try {
    await io.rmdir(dir)
  } catch (error) {
    if (error?.code !== 'ENOTEMPTY' && error?.code !== 'EEXIST' && error?.code !== 'ENOENT') throw error
  }
  return { removed, missing: false }
}

/**
 * Add the recursively nested subagent Sessions of the roots. Side
 * conversations, rewinds, and ordinary forks keep their own lifecycle and are
 * never swept in.
 * @param roots - directly requested Session ids.
 * @param headers - stored Session headers used for the parent links.
 * @returns unique target ids, roots first, then descendants in discovery order.
 */
export function expandSubagentTargets(roots, headers) {
  const children = new Map()
  for (const header of headers ?? []) {
    if (header === null || typeof header !== 'object') continue
    if (header.origin !== 'subagent') continue
    const parent = header.parentSession
    const id = header.id
    if (typeof parent !== 'string' || typeof id !== 'string') continue
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, [id])
    else siblings.push(id)
  }
  const targets = new Set()
  const queue = [...(roots ?? [])]
  while (queue.length > 0) {
    const id = queue.shift()
    if (typeof id !== 'string' || id.length === 0 || targets.has(id)) continue
    targets.add(id)
    for (const child of children.get(id) ?? []) queue.push(child)
  }
  return [...targets]
}

/**
 * Resolve the Session ids a Workspace deletion covers: the registry account
 * plus live Sessions whose recorded cwd is the Workspace directory (a blank
 * draft may not be accounted yet).
 * @param workspace - registry Workspace, or undefined.
 * @param liveSessions - currently attached Session objects.
 * @returns unique candidate ids in account order, then live-only additions.
 */
export function workspaceTargetIds(workspace, liveSessions) {
  const ids = new Set(Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : [])
  const path = workspace?.path
  for (const session of liveSessions ?? []) {
    if (session === null || typeof session !== 'object') continue
    if (typeof path !== 'string' || path.length === 0) break
    if (session.header?.cwd === path && typeof session.id === 'string') ids.add(session.id)
  }
  return [...ids]
}

/**
 * Serialize destructive operations so concurrent menu clicks cannot interleave
 * their registry reads and file removals.
 * @returns an enqueue function that always runs the next operation.
 */
export function createSerialQueue() {
  let chain = Promise.resolve()
  return (operation) => {
    const run = chain.then(operation, operation)
    chain = run.then(() => undefined, () => undefined)
    return run
  }
}

/**
 * Render an unknown rejection as its message.
 * @param reason - thrown value.
 * @returns message text.
 */
export function messageOf(reason) {
  return reason instanceof Error ? reason.message : String(reason)
}

/** Marker carried by this plugin's candidate filter, recovered through proxy reads. */
export const CANDIDATE_FILTER_MARK = Symbol.for('dsh-delete-sessions.candidate-filter')

/**
 * Session ids the Workspace registry reports as hidden. A registry that is
 * not ready, or that throws, hides nothing: the `@` menu must keep working.
 * @param registry - the `workspaceRegistry` service, or undefined.
 * @returns the archived Session ids, in registry order.
 */
export function archivedSessionIds(registry) {
  try {
    const ids = registry?.archivedSessionIds
    if (!Array.isArray(ids)) return []
    return ids.filter(id => typeof id === 'string' && id.length > 0)
  } catch {
    return []
  }
}

/**
 * Wrap one candidate source so hidden Sessions never reach the `@` menu.
 *
 * The hidden ids are read on every call, so a Session deleted after the menu
 * opened is dropped by the next keystroke. The source is asked for more rows
 * than requested because dropping hidden rows would otherwise leave the menu
 * short: at most one row per hidden id can disappear.
 * @param original - the resolver's own `listCandidates`.
 * @param hiddenIdsOf - reads the Session ids to drop.
 * @returns a candidate source with the resolver's signature.
 */
export function wrapCandidateSource(original, hiddenIdsOf) {
  return async function filteredCandidates(agent, query, limit, signal) {
    // The reader may answer with a freshly built set; copying it twice would
    // cost a set per keystroke once blank ids join the archive ledger.
    const reported = hiddenIdsOf()
    const hidden = reported instanceof Set ? reported : new Set(reported)
    const requested = typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined
    const fetchLimit = requested === undefined
      ? limit
      : Math.min(requested + hidden.size, Number.MAX_SAFE_INTEGER)
    const candidates = await original.call(this, agent, query, fetchLimit, signal)
    if (!Array.isArray(candidates)) return candidates
    const visible = candidates.filter(candidate => !hidden.has(candidate?.sessionId))
    return requested === undefined ? visible : visible.slice(0, requested)
  }
}

/**
 * Install the candidate filter on one resolver instance.
 * @param resolver - the `sessionReferenceResolver` service, or undefined.
 * @param hiddenIdsOf - reads the Session ids to drop.
 * @returns whether the filter is active and an idempotent restore capability.
 */
export function installCandidateFilter(resolver, hiddenIdsOf) {
  const noop = () => {}
  if (resolver === null || typeof resolver !== 'object' || typeof resolver.listCandidates !== 'function') {
    return { installed: false, restore: noop }
  }
  const marked = resolver.listCandidates?.[CANDIDATE_FILTER_MARK] === true
  // A foreign own property means another plugin already replaced the source;
  // wrapping it would silently extend that plugin's behaviour too.
  if (!marked && Object.hasOwn(resolver, 'listCandidates')) {
    return { installed: false, restore: noop }
  }
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    try {
      if (resolver.listCandidates?.[CANDIDATE_FILTER_MARK] === true) delete resolver.listCandidates
    } catch {
      // The service is already unwound; there is nothing left to restore.
    }
  }
  // A previous activation's filter survived without its restore; adopt it.
  if (marked) return { installed: true, restore }
  const wrapped = wrapCandidateSource(resolver.listCandidates, hiddenIdsOf)
  wrapped[CANDIDATE_FILTER_MARK] = true
  resolver.listCandidates = wrapped
  return { installed: true, restore }
}
