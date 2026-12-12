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
  removeSessionArtifacts,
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
