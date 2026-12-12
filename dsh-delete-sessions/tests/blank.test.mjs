import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BLANK_KEYS,
  DEFAULT_BLANK_MAX_AGE_HOURS,
  blankFlagOf,
  blankMaxAgeMs,
  cachedBlankFacts,
  createBlankIndex,
  hiddenSessionIds,
  selectBlankPruneTargets,
  titleOf,
} from '../lib/blank.js'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = 1_700_000_000_000
const OLD = NOW - 2 * DAY_MS
const FRESH = NOW - 60_000

test('blankFlagOf reads the projection flag and tolerates a miss', () => {
  assert.equal(blankFlagOf({ values: { sessionListMetadata: { blank: true } } }), true)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: { blank: false } } }), false)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: {} } }), undefined)
  assert.equal(blankFlagOf({ values: { sessionListMetadata: null } }), undefined)
  assert.equal(blankFlagOf({ values: {} }), undefined)
  assert.equal(blankFlagOf({}), undefined)
  assert.equal(blankFlagOf(undefined), undefined)
})

test('titleOf accepts only a non-empty string title', () => {
  assert.equal(titleOf({ values: { title: 'Fix the parser' } }), 'Fix the parser')
  assert.equal(titleOf({ values: { title: '  padded  ' } }), 'padded')
  assert.equal(titleOf({ values: { title: '   ' } }), undefined)
  assert.equal(titleOf({ values: { title: 42 } }), undefined)
  assert.equal(titleOf({ values: {} }), undefined)
  assert.equal(titleOf(undefined), undefined)
})

test('cachedBlankFacts reads one zero-I/O snapshot with both keys', () => {
  const calls = []
  const projections = {
    getProjectionsFromCache(header, keys) {
      calls.push([header.id, keys])
      return { values: { sessionListMetadata: { blank: true }, title: 'Named blank' } }
    },
  }
  assert.deepEqual(cachedBlankFacts(projections, { id: 'session-a' }), { blank: true, titled: true })
  assert.deepEqual(calls, [['session-a', BLANK_KEYS]])
})

test('cachedBlankFacts never throws out of a missing or failing cache', () => {
  const failing = { getProjectionsFromCache: () => { throw new Error('closed') } }
  assert.deepEqual(cachedBlankFacts(failing, { id: 'a' }), {})
  assert.deepEqual(cachedBlankFacts(undefined, { id: 'a' }), {})
  assert.deepEqual(cachedBlankFacts({}, { id: 'a' }), {})
  assert.deepEqual(
    cachedBlankFacts({ getProjectionsFromCache: () => undefined }, { id: 'a' }),
    { blank: undefined, titled: false },
  )
  assert.deepEqual(
    cachedBlankFacts({ getProjectionsFromCache: () => ({ values: { sessionListMetadata: { blank: false } } }) }, { id: 'a' }),
    { blank: false, titled: false },
  )
})

test('selectBlankPruneTargets removes only provably abandoned blanks', () => {
  const entries = [
    { id: 'stale-blank', createdAt: OLD, blank: true },
    { id: 'fresh-blank', createdAt: FRESH, blank: true },
    { id: 'started', createdAt: OLD, blank: false },
    { id: 'unknown', createdAt: OLD, blank: undefined },
    { id: 'live', createdAt: OLD, blank: true, live: true },
    { id: 'pinned', createdAt: OLD, blank: true, pinned: true },
    { id: 'archived', createdAt: OLD, blank: true, archived: true },
    { id: 'titled', createdAt: OLD, blank: true, titled: true },
    { id: 'bad-time', createdAt: 'yesterday', blank: true },
  ]
  assert.deepEqual(
    selectBlankPruneTargets(entries, { now: NOW, maxAgeMs: DAY_MS }),
    ['stale-blank'],
  )
})

test('selectBlankPruneTargets keeps entry order, skips duplicates, and tolerates junk', () => {
  const entries = [
    { id: 'a', createdAt: OLD, blank: true },
    { id: 'b', createdAt: OLD, blank: true },
    { id: 'a', createdAt: OLD, blank: true },
    { id: '', createdAt: OLD, blank: true },
    null,
  ]
  assert.deepEqual(selectBlankPruneTargets(entries, { now: NOW, maxAgeMs: 0 }), ['a', 'b'])
  assert.deepEqual(selectBlankPruneTargets(undefined, { now: NOW }), [])
  assert.deepEqual(selectBlankPruneTargets([], { now: NOW }), [])
})

test('selectBlankPruneTargets applies the default age when none is given', () => {
  const young = [{ id: 'young', createdAt: NOW - 5 * 60 * 1000, blank: true }]
  assert.deepEqual(selectBlankPruneTargets(young, { now: NOW }), [])

  const stale = [{
    id: 'stale',
    createdAt: NOW - (DEFAULT_BLANK_MAX_AGE_HOURS + 1) * 60 * 60 * 1000,
    blank: true,
  }]
  assert.deepEqual(selectBlankPruneTargets(stale, { now: NOW }), ['stale'])
})

test('blankMaxAgeMs converts a usable hour count and falls back otherwise', () => {
  assert.equal(blankMaxAgeMs(2), 2 * 60 * 60 * 1000)
  assert.equal(blankMaxAgeMs(undefined), DEFAULT_BLANK_MAX_AGE_HOURS * 60 * 60 * 1000)
  assert.equal(blankMaxAgeMs(0), DEFAULT_BLANK_MAX_AGE_HOURS * 60 * 60 * 1000)
  assert.equal(blankMaxAgeMs('4'), DEFAULT_BLANK_MAX_AGE_HOURS * 60 * 60 * 1000)
  assert.equal(blankMaxAgeMs(1.5), DEFAULT_BLANK_MAX_AGE_HOURS * 60 * 60 * 1000)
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
