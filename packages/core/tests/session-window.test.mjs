/**
 * Unit tests for the per-session convergence state machine.
 *
 * These pin the invariant whose absence shipped the continuous-compaction
 * defect: `compactIfNeeded('pressure')` is called by the parent on *every* step,
 * so it must be idempotent for unchanged input. That is a cross-call property of
 * per-session state, which is exactly what a pure `planNextTransition` test
 * could not see (KNOWN-ISSUES §1, REVIEW §3.2).
 *
 * `SessionWindow` is Harness-free by construction, so plain `node --test` covers
 * the whole mechanism without mounting a plugin.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SessionWindow } from '../dist/index.js'
import { defaultPlan, resolvePlan, windowCap } from '../dist/index.js'

/** A default plan with per-test overrides. */
function plan(overrides = {}) {
	return { ...defaultPlan(), ...overrides }
}

const CONVERGENCE_KEYS = [
	'growthFloorTokens',
	'minStepsBetweenTransitions',
	'maxTransitionsPerTurn',
	'minShrinkRatio',
]

// ------------------------------------------------------------------- gates

test('under the cap the gate declines with under-budget', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	assert.deepEqual(w.shouldCompact(windowCap(p) - 1, p), { allowed: false, reason: 'under-budget' })
	// Exactly at the cap is still inside budget: the structural gate is `<=`.
	assert.deepEqual(w.shouldCompact(windowCap(p), p), { allowed: false, reason: 'under-budget' })
})

test('a window over the cap that never compacted is allowed', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	assert.deepEqual(w.shouldCompact(windowCap(p) + 1, p), { allowed: true, reason: 'ok' })
})

test('a second pressure check with no growth is a no-op', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	// Both totals stay above the 172032-token cap, so `no-growth` — not
	// `under-budget` — is the reason the second call is refused.
	const before = 250000
	const after = 200000

	w.noteStep()
	assert.equal(w.shouldCompact(before, p).reason, 'ok')
	// A transition that pays off: 20% of the window removed, above the 10%
	// floor, so this is not a saturation case.
	assert.equal(w.recordTransition({ beforeTokens: before, afterTokens: after }), false)

	// The defect: the parent calls the pressure path again on the very next step
	// with nothing new in the session. It must not transition, and the gate must
	// say why.
	w.noteStep()
	const second = w.shouldCompact(after, p)
	assert.equal(second.allowed, false)
	assert.equal(second.reason, 'no-growth')
	// Unchanged input stays refused for as long as it stays unchanged.
	assert.equal(w.shouldCompact(after, p).reason, 'no-growth')
	assert.equal(w.shouldCompact(after, p).allowed, false)
})

test('a step that has not elapsed declines with cooldown', () => {
	const p = defaultPlan() // minStepsBetweenTransitions: 2
	const w = new SessionWindow(p)
	w.noteStep()
	assert.equal(w.shouldCompact(200000, p).reason, 'ok')
	w.recordTransition({ beforeTokens: 200000, afterTokens: 100000 }) // lastStep = 1

	// Hysteresis alone would allow this (100K of new content since the commit),
	// but only one step has passed.
	w.noteStep()
	assert.deepEqual(w.shouldCompact(200000, p), { allowed: false, reason: 'cooldown' })

	w.noteStep()
	assert.equal(w.shouldCompact(200000, p).reason, 'ok')
})

test('the per-turn budget caps a long turn and a new turn resets it', () => {
	const p = plan({ maxTransitionsPerTurn: 2, minStepsBetweenTransitions: 1 })
	const w = new SessionWindow(p)

	w.noteStep()
	assert.equal(w.shouldCompact(300000, p).reason, 'ok')
	w.recordTransition({ beforeTokens: 300000, afterTokens: 200000 })
	w.noteStep()
	assert.equal(w.shouldCompact(250000, p).reason, 'ok')
	w.recordTransition({ beforeTokens: 250000, afterTokens: 180000 })

	w.noteStep()
	assert.deepEqual(w.shouldCompact(250000, p), { allowed: false, reason: 'turn-budget' })

	// A new turn earns a fresh budget, even though nothing else changed.
	w.resetTurn()
	assert.equal(w.shouldCompact(250000, p).reason, 'ok')
})

test('the structural gate is checked before every convergence gate', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	w.recordTransition({ beforeTokens: 250000, afterTokens: 245000 }) // saturated
	w.noteStep()
	// Under budget wins: a saturated session that shrank below the trigger point
	// must not report saturation, because the structural gate already closed.
	assert.equal(w.shouldCompact(1000, p).reason, 'under-budget')
})

// -------------------------------------------------------------- emergency

test('emergency bypasses under-budget, no-growth and cooldown', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	// Under-budget: normal declines, emergency allows.
	assert.equal(w.shouldCompact(1000, p).reason, 'under-budget')
	assert.deepEqual(w.shouldCompact(1000, p, { emergency: true }), { allowed: true, reason: 'ok' })

	// After a committed transition, normal declines with cooldown/no-growth;
	// emergency bypasses both.
	w.noteStep()
	w.recordTransition({ beforeTokens: 300000, afterTokens: 200000 }) // lastStep = 2
	w.noteStep()
	assert.equal(w.shouldCompact(200000, p).reason, 'no-growth')
	assert.deepEqual(w.shouldCompact(200000, p, { emergency: true }), { allowed: true, reason: 'ok' })
	// Cooldown would also close the normal gate on growth at the same step.
	w.lastTokens = 0
	assert.equal(w.shouldCompact(250000, p).reason, 'cooldown')
	assert.deepEqual(w.shouldCompact(250000, p, { emergency: true }), { allowed: true, reason: 'ok' })
})

test('emergency still applies and consumes saturated and fruitless', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	w.recordTransition({ beforeTokens: 250000, afterTokens: 245000 }) // saturated
	w.noteStep()
	assert.deepEqual(w.shouldCompact(245000, p, { emergency: true }), {
		allowed: false,
		reason: 'saturated',
	})
	assert.equal(w.saturated, false, 'the flag was consumed by the emergency check')
	assert.deepEqual(w.shouldCompact(245000, p, { emergency: true }), { allowed: true, reason: 'ok' })

	const f = new SessionWindow(p)
	f.noteStep()
	f.noteFailedAttempt(200000)
	assert.deepEqual(f.shouldCompact(200000, p, { emergency: true }), {
		allowed: false,
		reason: 'fruitless',
	})
	assert.equal(f.fruitless, false, 'the flag was consumed by the emergency check')
	assert.deepEqual(f.shouldCompact(200000, p, { emergency: true }), { allowed: true, reason: 'ok' })
})

test('emergency still respects the per-turn budget', () => {
	const p = plan({ maxTransitionsPerTurn: 1 })
	const w = new SessionWindow(p)
	w.noteStep()
	w.transitionsThisTurn = p.maxTransitionsPerTurn
	assert.deepEqual(w.shouldCompact(999999, p, { emergency: true }), {
		allowed: false,
		reason: 'turn-budget',
	})
})

// -------------------------------------------------------------- saturation

test('a transition that barely shrinks saturates and is reported before any retry', () => {
	const p = defaultPlan() // minShrinkRatio: 0.1, growthFloorTokens: 8192
	const w = new SessionWindow(p)
	const before = 250000

	w.noteStep()
	assert.equal(w.shouldCompact(before, p).reason, 'ok')
	// 5000 tokens of a 250000-token window: 2%, below the 10% floor. Compacting
	// this region is not paying off.
	assert.equal(w.recordTransition({ beforeTokens: before, afterTokens: 245000 }), true)
	assert.equal(w.saturated, true)

	// Unchanged input is still refused by hysteresis, not by saturation.
	w.noteStep()
	assert.equal(w.shouldCompact(245000, p).reason, 'no-growth')

	// Real growth past the floor reaches the saturation gate...
	w.noteStep()
	const grown = 245000 + p.growthFloorTokens
	assert.deepEqual(w.shouldCompact(grown, p), { allowed: false, reason: 'saturated' })
	// ...clears it, because that growth is exactly the "new content legitimately
	// arrived" condition...
	assert.equal(w.saturated, false)
	// ...and the following check proceeds.
	w.noteStep()
	assert.equal(w.shouldCompact(grown, p).reason, 'ok')
})

test('a new turn clears saturation', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	w.recordTransition({ beforeTokens: 250000, afterTokens: 245000 })
	assert.equal(w.saturated, true)

	w.resetTurn()
	assert.equal(w.saturated, false)
	assert.equal(w.transitionsThisTurn, 0)

	w.noteStep()
	w.noteStep()
	assert.equal(w.shouldCompact(245000 + p.growthFloorTokens, p).reason, 'ok')
})

test('growth past the floor re-opens the gate after a paid-off transition', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	w.noteStep()
	// 300000 -> 200000: still above the cap, and a paid-off 33% shrink.
	w.recordTransition({ beforeTokens: 300000, afterTokens: 200000 })

	w.noteStep()
	assert.equal(w.shouldCompact(200000, p).reason, 'no-growth')
	w.noteStep()
	assert.equal(w.shouldCompact(200000 + p.growthFloorTokens - 1, p).reason, 'no-growth')
	assert.equal(w.shouldCompact(200000 + p.growthFloorTokens, p).reason, 'ok')
})

// ------------------------------------------------------------ session state

test('two sessions keep independent convergence state', () => {
	const p = defaultPlan()
	const a = new SessionWindow(p)
	const b = new SessionWindow(p)

	a.noteStep()
	a.recordTransition({ beforeTokens: 300000, afterTokens: 200000 })
	b.noteStep()

	assert.equal(a.shouldCompact(200000, p).reason, 'no-growth')
	assert.deepEqual(b.shouldCompact(200000, p), { allowed: true, reason: 'ok' })
})

test('snapshot() is plain, detached and JSON-safe', () => {
	const p = defaultPlan()
	const w = new SessionWindow(p)
	const fresh = w.snapshot()
	// `lastStep` is null before the first transition so the ledger record stays
	// JSON-clean (a -Infinity sentinel would serialize to null anyway).
	assert.equal(fresh.lastStep, null)
	assert.deepEqual(fresh.stats, { demotions: 0, merges: 0, localFolds: 0, llmFolds: 0, declined: 0, offloads: 0 })

	w.noteStep()
	w.recordTransition({ beforeTokens: 250000, afterTokens: 200000 })
	w.stats.demotions = 3

	const snap = w.snapshot()
	assert.deepEqual(Object.keys(snap).sort(), [
		'fruitless',
		'lastStep',
		'lastTokens',
		'saturated',
		'stats',
		'step',
		'transitionsThisTurn',
	])
	assert.deepEqual(snap, JSON.parse(JSON.stringify(snap)))
	snap.stats.demotions = 999
	assert.equal(w.stats.demotions, 3, 'the snapshot is a copy, not a live view')
})

// ------------------------------------------------------------ config -> plan

test('resolvePlan falls back per field for the four convergence keys', () => {
	const defaults = defaultPlan()
	assert.equal(defaults.growthFloorTokens, 8192)
	assert.equal(defaults.minStepsBetweenTransitions, 2)
	assert.equal(defaults.maxTransitionsPerTurn, 6)
	assert.equal(defaults.minShrinkRatio, 0.1)

	const empty = resolvePlan({})
	for (const key of CONVERGENCE_KEYS) assert.equal(empty[key], defaults[key], `${key} defaults`)

	const adopted = resolvePlan({
		growthFloorTokens: 2048,
		minStepsBetweenTransitions: 5,
		maxTransitionsPerTurn: 2,
		minShrinkRatio: 0.25,
	})
	assert.equal(adopted.growthFloorTokens, 2048)
	assert.equal(adopted.minStepsBetweenTransitions, 5)
	assert.equal(adopted.maxTransitionsPerTurn, 2)
	assert.equal(adopted.minShrinkRatio, 0.25)

	// The existing top-level pattern: any non-finite, non-number value falls back
	// per field, so a malformed row can never produce NaN comparisons.
	const malformed = resolvePlan({
		growthFloorTokens: Number.NaN,
		minStepsBetweenTransitions: 'two',
		maxTransitionsPerTurn: Infinity,
		minShrinkRatio: null,
	})
	for (const key of CONVERGENCE_KEYS) {
		assert.equal(malformed[key], defaults[key], `${key} falls back`)
		assert.equal(typeof malformed[key], 'number')
		assert.ok(Number.isFinite(malformed[key]))
	}
})
