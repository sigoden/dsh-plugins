import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BLANK_KEYS,
  blankFlagOf,
  cachedBlankFacts,
  createBlankIndex,
  hiddenSessionIds,
} from '../lib/blank.js'

test('blankFlagOf reads the projection flag and tolerates a miss', () => {
  assert.equal(blankFlagOf({ values: { sessionListMetadata: { blank: true } } }), true)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: { blank: false } } }), false)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: {} } }), undefined)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: null } }), undefined)
  assert.equal(blankFlagOf({ values: {} }), undefined)
  assert.equal(blankFlagOf({}), undefined)
  assert.equal(blankFlagOf(undefined), undefined)
})

test('cachedBlankFacts reads one zero-I/O snapshot', () => {
  const calls = []
  const projections = {
    getProjectionsFromCache(header, keys) {
      calls.push([header.id, keys])
      return { values: { sessionListMetadata: { blank: true } } }
    },
  }
  assert.deepEqual(cachedBlankFacts(projections, { id: 'session-a' }), { blank: true })
  assert.deepEqual(calls, [['session-a', BLANK_KEYS]])
})

test('cachedBlankFacts never throws out of a missing or failing cache', () => {
  const failing = { getProjectionsFromCache: () => { throw new Error('closed') } }
  assert.deepEqual(cachedBlankFacts(failing, { id: 'a' }), {})
  assert.deepEqual(cachedBlankFacts(undefined, { id: 'a' }), {})
  assert.deepEqual(cachedBlankFacts({}, { id: 'a' }), {})
  assert.deepEqual(
    cachedBlankFacts({ getProjectionsFromCache: () => undefined }, { id: 'a' }),
    { blank: undefined },
  )
  assert.deepEqual(
    cachedBlankFacts({ getProjectionsFromCache: () => ({ values: { sessionListMetadata: { blank: false } } }) }, { id: 'a' }),
    { blank: false },
  )
})

test('hiddenSessionIds merges archived and blank ids into one set', () => {
  const hidden = hiddenSessionIds(['archived', '', 42, null], new Set(['blank', 'archived']))
  assert.deepEqual([...hidden].sort(), ['archived', 'blank'])
  assert.deepEqual([...hiddenSessionIds(undefined, undefined)], [])
})

test('createBlankIndex seeds blanks from the live store and the stored corpus', async () => {
  const live = [{ id: 'live-blank' }, { id: 'live-started' }]
  const metadata = new Map([
    ['live-blank', { blank: true }],
    ['live-started', { blank: false }],
  ])
  const cache = new Map([
    ['stored-blank', { values: { sessionListMetadata: { blank: true } } }],
    ['stored-started', { values: { sessionListMetadata: { blank: false } } }],
    ['stored-unknown', undefined],
  ])
  const index = createBlankIndex({
    liveSessions: () => live,
    metadataOf: session => metadata.get(session.id),
    listRecords: async () => [
      { header: { id: 'stored-blank' } },
      { header: { id: 'stored-started' } },
      { header: { id: 'stored-unknown' } },
      // The live store wins over a stored header of the same id.
      { header: { id: 'live-blank' } },
    ],
    projectionsOf: () => ({ getProjectionsFromCache: header => cache.get(header.id) }),
  })
  await index.hydrate()
  assert.deepEqual(index.blankIds().sort(), ['live-blank', 'stored-blank'])
  assert.deepEqual(
    [...index.hiddenIds(['archived'])].sort(),
    ['archived', 'live-blank', 'stored-blank'],
  )
})

test('createBlankIndex follows creation, first turn, and deletion', () => {
  const metadata = new Map([
    ['fresh', { blank: true }],
    ['started', { blank: false }],
  ])
  const index = createBlankIndex({ metadataOf: session => metadata.get(session.id) })
  index.onCreated({ id: 'fresh' })
  assert.deepEqual(index.blankIds(), ['fresh'])

  index.onEvent({ id: 'fresh' }, { type: 'turn/start' })
  assert.deepEqual(index.blankIds(), [])

  index.onCreated({ id: 'started' })
  assert.deepEqual(index.blankIds(), [])

  index.onCreated({ id: 'fresh' })
  index.forget('fresh')
  assert.deepEqual(index.blankIds(), [])
})

test('createBlankIndex tolerates missing readers and junk input', async () => {
  const index = createBlankIndex()
  await index.hydrate()
  assert.deepEqual(index.blankIds(), [])
  index.onCreated(undefined)
  index.onEvent(undefined, { type: 'turn/start' })
  index.forget(undefined)
  assert.deepEqual([...index.hiddenIds(undefined)], [])
})
