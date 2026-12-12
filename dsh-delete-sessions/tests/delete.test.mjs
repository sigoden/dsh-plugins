import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import {
  archivedSessionIds,
  artifactDirOf,
  createSerialQueue,
  expandSubagentTargets,
  installCandidateFilter,
  isSessionArtifact,
  knownProjectionIds,
  orphanProjectionKeys,
  projectionCacheTable,
  purgeProjectionRecord,
  removeSessionArtifacts,
  sweepProjectionRecords,
  wrapCandidateSource,
  workspaceTargetIds,
} from '../lib/delete.js'

/** Build a disposable Session-owned directory under a fresh temporary root. */
async function sessionDir() {
  const root = await mkdtemp(join(tmpdir(), 'delete-sessions-'))
  const dir = join(root, 'session-abc')
  await mkdir(dir)
  return { root, dir }
}

test('artifactDirOf resolves only JSONL per-session locations', () => {
  assert.equal(artifactDirOf({ location: { kind: 'jsonl', path: '/root/project/session-a/session.v4.jsonl.zstd' } }), '/root/project/session-a')
  assert.equal(artifactDirOf({ location: { kind: 'sqlite', path: '/root/db' } }), undefined)
  assert.equal(artifactDirOf({}), undefined)
  assert.equal(artifactDirOf(undefined), undefined)
})

test('isSessionArtifact accepts canonical generations and the lock only', () => {
  assert.equal(isSessionArtifact('session.v4.jsonl.zstd'), true)
  assert.equal(isSessionArtifact('session.jsonl'), true)
  assert.equal(isSessionArtifact('session.lock'), true)
  assert.equal(isSessionArtifact('notes.txt'), false)
  assert.equal(isSessionArtifact('session.v4.jsonl.zstd.tmp'), false)
})

test('projectionCacheTable resolves the keyed table through the domain API', () => {
  const table = { delete: async () => true }
  const domain = { table: name => (name === 'sessions' ? table : undefined) }
  const service = { get: name => (name === 'session_projcache' ? domain : undefined) }
  assert.equal(projectionCacheTable(service), table)

  assert.equal(projectionCacheTable(undefined), undefined)
  assert.equal(projectionCacheTable({}), undefined)
  assert.equal(projectionCacheTable({ get: () => undefined }), undefined)
  assert.equal(projectionCacheTable({ get: () => ({}) }), undefined)
  assert.equal(projectionCacheTable({ get: () => ({ table: () => ({}) }) }), undefined)
  assert.equal(projectionCacheTable({ get: () => { throw new Error('closed') } }), undefined)
})

test('orphanProjectionKeys drops only keys with no known Session', () => {
  assert.deepEqual(orphanProjectionKeys(['a', 'b', 'c'], new Set(['b'])), ['a', 'c'])
  assert.deepEqual(orphanProjectionKeys(['a'], []), ['a'])
  assert.deepEqual(orphanProjectionKeys([], new Set()), [])
  assert.deepEqual(orphanProjectionKeys(['a', 42, null, ''], ['a']), [])
  assert.deepEqual(orphanProjectionKeys(undefined, undefined), [])
})

test('knownProjectionIds merges persisted headers and live Sessions', () => {
  assert.deepEqual(
    [...knownProjectionIds([{ header: { id: 'a' } }, { header: {} }, null], [{ id: 'b' }, {}, null])],
    ['a', 'b'],
  )
  assert.deepEqual([...knownProjectionIds(undefined, undefined)], [])
})

test('purgeProjectionRecord deletes the keyed record and tolerates a missing table', async () => {
  const calls = []
  const table = { delete: async (key) => { calls.push(key); return true } }
  assert.equal(await purgeProjectionRecord(table, 'session-a'), true)
  assert.deepEqual(calls, ['session-a'])
  assert.equal(await purgeProjectionRecord(undefined, 'session-a'), false)
})

test('sweepProjectionRecords deletes only records with no known Session', async () => {
  const batch = []
  const table = {
    keys: () => ['session-a', 'session-b', 'session-c'][Symbol.iterator](),
    deleteMany: async (keys) => { batch.push(...keys); return keys.length },
  }
  assert.equal(await sweepProjectionRecords(table, new Set(['session-b'])), 2)
  assert.deepEqual(batch, ['session-a', 'session-c'])

  const single = []
  const fallback = {
    keys: () => ['session-a', 'session-b'][Symbol.iterator](),
    delete: async (key) => { single.push(key); return key === 'session-a' },
  }
  assert.equal(await sweepProjectionRecords(fallback, new Set()), 1)
  assert.deepEqual(single, ['session-a', 'session-b'])

  assert.equal(await sweepProjectionRecords(undefined, new Set()), 0)
  const empty = { keys: () => [][Symbol.iterator](), deleteMany: async () => { throw new Error('must not run') } }
  assert.equal(await sweepProjectionRecords(empty, new Set(['a'])), 0)
})

test('removeSessionArtifacts deletes logs and the lock but keeps unrelated files', async () => {
  const { root, dir } = await sessionDir()
  try {
    await writeFile(join(dir, 'session.v3.jsonl.zstd'), 'v3')
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), 'v4')
    await writeFile(join(dir, 'session.lock'), '')
    await writeFile(join(dir, 'notes.txt'), 'keep me')

    assert.deepEqual(await removeSessionArtifacts(dir), { removed: 3, missing: false })
    assert.deepEqual((await readdir(dir)).sort(), ['notes.txt'])

    await rm(join(dir, 'notes.txt'))
    assert.deepEqual(await removeSessionArtifacts(dir), { removed: 0, missing: false })
    assert.deepEqual(await readdir(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('removeSessionArtifacts tolerates a missing directory and refuses project roots', async () => {
  const { root, dir } = await sessionDir()
  try {
    assert.deepEqual(await removeSessionArtifacts(join(root, 'nope')), { removed: 0, missing: true })
    const project = join(root, '--home-user-project--')
    await mkdir(project)
    await assert.rejects(() => removeSessionArtifacts(project), /non-session directory/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('removeSessionArtifacts refuses a symlinked session directory', async () => {
  const { root, dir } = await sessionDir()
  const link = join(dirname(dir), 'session-link')
  try {
    await symlink(dir, link)
    await assert.rejects(() => removeSessionArtifacts(link), /unexpected session artifact path/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('expandSubagentTargets walks nested subagents only', () => {
  const headers = [
    { id: 'root' },
    { id: 'child', parentSession: 'root', origin: 'subagent' },
    { id: 'grandchild', parentSession: 'child', origin: 'subagent' },
    { id: 'side', parentSession: 'root', origin: 'side' },
    { id: 'rewind', parentSession: 'root', origin: 'rewind' },
    { id: 'fork', parentSession: 'root' },
  ]
  assert.deepEqual(expandSubagentTargets(['root'], headers), ['root', 'child', 'grandchild'])
})

test('workspaceTargetIds merges the account with live sessions in the directory', () => {
  assert.deepEqual(
    workspaceTargetIds(
      { sessionIds: ['a', 'b'], path: '/work/project' },
      [
        { id: 'b', header: { cwd: '/work/project' } },
        { id: 'draft', header: { cwd: '/work/project' } },
        { id: 'other', header: { cwd: '/work/elsewhere' } },
      ],
    ),
    ['a', 'b', 'draft'],
  )
})

test('createSerialQueue runs operations in submission order', async () => {
  const enqueue = createSerialQueue()
  const order = []
  const first = enqueue(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    order.push('first')
  })
  const second = enqueue(async () => {
    order.push('second')
  })
  await Promise.all([first, second])
  assert.deepEqual(order, ['first', 'second'])
})

test('archivedSessionIds reads the registry set and hides nothing when it fails', () => {
  assert.deepEqual(archivedSessionIds({ archivedSessionIds: ['a', '', 'b', 3] }), ['a', 'b'])
  assert.deepEqual(archivedSessionIds({}), [])
  assert.deepEqual(archivedSessionIds(undefined), [])
  assert.deepEqual(archivedSessionIds({
    get archivedSessionIds() {
      throw new Error('registry not ready')
    },
  }), [])
})

test('wrapCandidateSource drops hidden ids and over-fetches by their count', async () => {
  const calls = []
  const source = wrapCandidateSource(async (agent, query, limit, signal) => {
    calls.push({ agent, query, limit, signal })
    return [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }]
  }, () => ['b'])
  assert.deepEqual(await source('agent', 'query', 2, 'signal'), [{ sessionId: 'a' }, { sessionId: 'c' }])
  assert.deepEqual(calls, [{ agent: 'agent', query: 'query', limit: 3, signal: 'signal' }])
})

test('wrapCandidateSource reuses a hidden Set without copying it', async () => {
  const hidden = new Set(['gone'])
  let requested
  const source = wrapCandidateSource(async (_agent, _query, limit) => {
    requested = limit
    return [{ sessionId: 'a' }, { sessionId: 'gone' }]
  }, () => hidden)
  assert.deepEqual(await source('agent', '', 5), [{ sessionId: 'a' }])
  assert.equal(requested, 6)
  assert.deepEqual([...hidden], ['gone'])
})

test('wrapCandidateSource backfills the requested count after filtering', async () => {
  let requested
  const rows = [{ sessionId: 'gone-1' }, { sessionId: 'a' }, { sessionId: 'gone-2' }, { sessionId: 'b' }]
  const source = wrapCandidateSource(async (_agent, _query, limit) => {
    requested = limit
    return rows
  }, () => ['gone-1', 'gone-2'])
  assert.deepEqual(await source('agent', '', 2), [{ sessionId: 'a' }, { sessionId: 'b' }])
  assert.equal(requested, 4)
})

test('wrapCandidateSource leaves an unspecified limit to the original source', async () => {
  let requested = 'unset'
  const source = wrapCandidateSource(async (_agent, _query, limit) => {
    requested = limit
    return [{ sessionId: 'a' }, { sessionId: 'gone' }]
  }, () => ['gone'])
  assert.deepEqual(await source('agent', '', undefined), [{ sessionId: 'a' }])
  assert.equal(requested, undefined)
})

test('wrapCandidateSource keeps the receiver, non-array results, and rejections', async () => {
  const resolver = {
    config: { marker: 'receiver' },
    async listCandidates() {
      return [{ sessionId: this.config.marker }]
    },
  }
  const source = wrapCandidateSource(resolver.listCandidates, () => [])
  assert.deepEqual(await source.call(resolver, 'agent', '', 5), [{ sessionId: 'receiver' }])

  const empty = wrapCandidateSource(async () => undefined, () => ['gone'])
  assert.equal(await empty('agent'), undefined)

  const failing = wrapCandidateSource(async () => { throw new Error('candidate failure') }, () => [])
  await assert.rejects(failing('agent'), /candidate failure/)
})

test('installCandidateFilter shadows the prototype source and restores it', async () => {
  const hidden = ['gone']
  const resolver = Object.create({
    async listCandidates() {
      return [{ sessionId: 'a' }, { sessionId: 'gone' }]
    },
  })
  const first = installCandidateFilter(resolver, () => hidden)
  assert.equal(first.installed, true)
  assert.equal(Object.hasOwn(resolver, 'listCandidates'), true)
  assert.deepEqual((await resolver.listCandidates('agent', '', 10)).map(row => row.sessionId), ['a'])

  // A second activation adopts the surviving filter instead of wrapping it twice.
  const second = installCandidateFilter(resolver, () => hidden)
  assert.equal(second.installed, true)
  assert.deepEqual((await resolver.listCandidates('agent', '', 10)).map(row => row.sessionId), ['a'])

  first.restore()
  assert.equal(Object.hasOwn(resolver, 'listCandidates'), false)
  assert.deepEqual((await resolver.listCandidates()).map(row => row.sessionId), ['a', 'gone'])
  first.restore()
  second.restore()
  assert.equal(Object.hasOwn(resolver, 'listCandidates'), false)
})

test('installCandidateFilter refuses a missing or foreign candidate source', () => {
  assert.equal(installCandidateFilter(undefined, () => []).installed, false)
  assert.equal(installCandidateFilter({}, () => []).installed, false)

  const foreignSource = async () => [{ sessionId: 'a' }]
  const foreign = { listCandidates: foreignSource }
  const result = installCandidateFilter(foreign, () => ['a'])
  assert.equal(result.installed, false)
  assert.equal(typeof result.restore, 'function')
  assert.equal(Object.hasOwn(foreign, 'listCandidates'), true)
  assert.equal(foreign.listCandidates, foreignSource)
})
