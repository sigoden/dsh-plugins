import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import {
  artifactDirOf,
  createSerialQueue,
  expandSubagentTargets,
  isSessionArtifact,
  knownProjectionIds,
  orphanProjectionKeys,
  projectionCacheTable,
  purgeProjectionRecord,
  removeSessionArtifacts,
  sweepProjectionRecords,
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
