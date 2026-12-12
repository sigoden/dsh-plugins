/**
 * Headless deletion helpers: stored-artifact removal, target expansion, and
 * serialized execution. The module imports only Node builtins so it can be
 * unit-tested without a running Harness.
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
