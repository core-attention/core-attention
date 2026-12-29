import test from 'node:test'
import assert from 'node:assert/strict'
import {
	DEFAULT_GUARD_POLICY,
	evaluateTransitionGuards,
	isEmergency,
	prefixTokensBefore,
	resolveGuardPolicy,
	retainedWorkTailTokens,
} from '../dist/index.js'

const NODES = [
	{ seq: 1, tokens: 100, kind: 'work' },
	{ seq: 2, tokens: 50, kind: 'work' },
	{ seq: 3, tokens: 200, kind: 'work' },
	{ seq: 4, tokens: 80, kind: 'work' },
	{ seq: 5, tokens: 30, kind: 'work' },
]

const SPAN = { start: 3, end: 4, to: 'MID', op: 'demote' }

test('DEFAULT_GUARD_POLICY is frozen with numeric guards disabled and reasoning protection on by default', () => {
	assert.equal(Object.isFrozen(DEFAULT_GUARD_POLICY), true)
	assert.deepEqual(DEFAULT_GUARD_POLICY, {
		minPrefixTokens: 0,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})
})

test('resolveGuardPolicy returns a fresh object and accepts direct or nested config', () => {
	const direct = resolveGuardPolicy({ minPrefixTokens: 10, retainTailTokens: 20, stopLineTokens: 30 })
	assert.deepEqual(direct, {
		minPrefixTokens: 10,
		retainTailTokens: 20,
		stopLineTokens: 30,
		protectReasoningPrefix: true,
	})
	assert.notEqual(direct, DEFAULT_GUARD_POLICY)
	assert.deepEqual(Object.keys(direct).sort(), [
		'minPrefixTokens',
		'protectReasoningPrefix',
		'retainTailTokens',
		'stopLineTokens',
	])

	const nested = resolveGuardPolicy({ guards: { minPrefixTokens: 11, protectReasoningPrefix: false } })
	assert.deepEqual(nested, {
		minPrefixTokens: 11,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: false,
	})

	assert.deepEqual(resolveGuardPolicy(), DEFAULT_GUARD_POLICY)
})

test('resolveGuardPolicy rejects non-finite, negative, and non-number values per field', () => {
	const resolved = resolveGuardPolicy({
		minPrefixTokens: -1,
		retainTailTokens: Infinity,
		stopLineTokens: '500',
	})
	assert.deepEqual(resolved, DEFAULT_GUARD_POLICY)

	const mixed = resolveGuardPolicy({ minPrefixTokens: 5, retainTailTokens: NaN, stopLineTokens: 0 })
	assert.deepEqual(mixed, {
		minPrefixTokens: 5,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})

	const customDefaults = resolveGuardPolicy(
		{ retainTailTokens: null },
		{ minPrefixTokens: 1, retainTailTokens: 2, stopLineTokens: 3, protectReasoningPrefix: false },
	)
	assert.deepEqual(customDefaults, {
		minPrefixTokens: 1,
		retainTailTokens: 2,
		stopLineTokens: 3,
		protectReasoningPrefix: false,
	})
})

test('prefixTokensBefore sums tokens strictly before startSeq', () => {
	assert.equal(prefixTokensBefore(NODES, 3), 150)
	assert.equal(prefixTokensBefore(NODES, 1), 0)
	assert.equal(prefixTokensBefore(NODES, 99), 460)
})

test('prefixTokensBefore ignores non-finite tokens and non-array input', () => {
	const nodes = [
		{ seq: 1, tokens: 10, kind: 'work' },
		{ seq: 2, tokens: NaN, kind: 'work' },
		{ seq: 3, kind: 'work' },
		{ seq: 4, tokens: Infinity, kind: 'work' },
		{ seq: 5, tokens: 20, kind: 'work' },
	]
	assert.equal(prefixTokensBefore(nodes, 10), 30)
	assert.equal(prefixTokensBefore(null, 3), 0)
	assert.equal(prefixTokensBefore(undefined, 3), 0)
})

test('retainedWorkTailTokens counts only work nodes after endSeq', () => {
	const nodes = [
		{ seq: 1, tokens: 100, kind: 'work' },
		{ seq: 2, tokens: 50, kind: 'work' },
		{ seq: 3, tokens: 200, kind: 'work' },
		{ seq: 4, tokens: 80, kind: 'work' },
		{ seq: 5, tokens: 30, kind: 'work' },
		{ seq: 6, tokens: 900, kind: 'tier', tier: 'LIGHT' },
	]
	assert.equal(retainedWorkTailTokens(nodes, 4), 30)
	// seq === endSeq is inside the span, not the retained tail
	assert.equal(retainedWorkTailTokens(nodes, 5), 0)
	assert.equal(retainedWorkTailTokens(nodes, 1), 360)
})

test('retainedWorkTailTokens ignores non-finite tokens and non-array input', () => {
	const nodes = [
		{ seq: 5, tokens: 10, kind: 'work' },
		{ seq: 6, tokens: Infinity, kind: 'work' },
		{ seq: 7, kind: 'work' },
		{ seq: 8, tokens: 20, kind: 'work' },
	]
	assert.equal(retainedWorkTailTokens(nodes, 4), 30)
	assert.equal(retainedWorkTailTokens(null, 4), 0)
})

test('isEmergency fires only when the stop line is configured and reached', () => {
	assert.equal(isEmergency(1000, { stopLineTokens: 0 }), false)
	assert.equal(isEmergency(1000, { stopLineTokens: 1001 }), false)
	assert.equal(isEmergency(1000, { stopLineTokens: 1000 }), true)
	assert.equal(isEmergency(1001, { stopLineTokens: 1000 }), true)
})

test('invalid spans fail closed with invalid-span', () => {
	const cases = [
		{ nodes: undefined, transition: SPAN },
		{ nodes: NODES, transition: undefined },
		{ nodes: NODES, transition: { ...SPAN, start: NaN } },
		{ nodes: NODES, transition: { ...SPAN, end: undefined } },
		{ nodes: NODES, transition: { ...SPAN, start: 4, end: 3 } },
		{ nodes: NODES, transition: { ...SPAN, start: 10, end: 12 } },
		{ nodes: [{ seq: 1, tokens: 0, kind: 'work' }], transition: { start: 1, end: 1, to: 'LIGHT' } },
		{ nodes: [{ seq: 1, kind: 'work' }], transition: { start: 1, end: 1, to: 'LIGHT' } },
		{ nodes: NODES, transition: { ...SPAN, to: 'TINY' } },
		{ nodes: NODES, transition: { ...SPAN, to: undefined } },
	]
	for (const input of cases) {
		const verdict = evaluateTransitionGuards({ ...input, policy: DEFAULT_GUARD_POLICY })
		assert.equal(verdict.allowed, false)
		assert.equal(verdict.reason, 'invalid-span')
		assert.equal(typeof verdict.prefixTokens, 'number')
		assert.equal(typeof verdict.retainedTailTokens, 'number')
	}
})

test('invalid-span carries the measured prefix and tail for debugging', () => {
	const verdict = evaluateTransitionGuards({
		nodes: NODES,
		transition: { ...SPAN, to: 'TINY' },
		accountedTokens: 500,
		policy: DEFAULT_GUARD_POLICY,
	})
	assert.deepEqual(verdict, {
		allowed: false,
		reason: 'invalid-span',
		prefixTokens: 150,
		retainedTailTokens: 30,
	})
})

test('prefix protection rejects when the prefix is below minPrefixTokens', () => {
	const blocked = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 500,
		policy: { minPrefixTokens: 151, retainTailTokens: 0, stopLineTokens: 0 },
	})
	assert.deepEqual(blocked, {
		allowed: false,
		reason: 'prefix-protected',
		prefixTokens: 150,
		retainedTailTokens: 30,
	})

	const passed = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 500,
		policy: { minPrefixTokens: 150, retainTailTokens: 0, stopLineTokens: 0 },
	})
	assert.equal(passed.allowed, true)
	assert.equal(passed.reason, 'ok')
})

test('tail retention applies to demote and blocks when the work tail is too small', () => {
	const blocked = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 500,
		policy: { minPrefixTokens: 0, retainTailTokens: 31, stopLineTokens: 0 },
	})
	assert.deepEqual(blocked, {
		allowed: false,
		reason: 'retains-tail',
		prefixTokens: 150,
		retainedTailTokens: 30,
	})

	const passed = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 500,
		policy: { minPrefixTokens: 0, retainTailTokens: 30, stopLineTokens: 0 },
	})
	assert.equal(passed.allowed, true)
	assert.equal(passed.reason, 'ok')
})

test('tail retention does not apply to non-demote transitions', () => {
	const merge = evaluateTransitionGuards({
		nodes: NODES,
		transition: { start: 3, end: 4, to: 'HEAVY', op: 'merge' },
		accountedTokens: 500,
		policy: { minPrefixTokens: 0, retainTailTokens: 1000, stopLineTokens: 0 },
	})
	assert.deepEqual(merge, {
		allowed: true,
		reason: 'ok',
		prefixTokens: 150,
		retainedTailTokens: 30,
	})
})

test('reason ordering is invalid-span, then prefix-protected, then retains-tail', () => {
	// Invalid span wins over both policy guards.
	const invalid = evaluateTransitionGuards({
		nodes: NODES,
		transition: { start: 4, end: 3, to: 'MID', op: 'demote' },
		accountedTokens: 99999,
		policy: { minPrefixTokens: 10000, retainTailTokens: 10000, stopLineTokens: 1 },
	})
	assert.equal(invalid.reason, 'invalid-span')

	// Prefix protection wins over tail retention.
	const prefixFirst = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 99999,
		policy: { minPrefixTokens: 10000, retainTailTokens: 10000, stopLineTokens: 1 },
	})
	assert.equal(prefixFirst.reason, 'prefix-protected')

	// Prefix guard disabled, tail guard blocks.
	const tailOnly = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 99999,
		policy: { minPrefixTokens: 0, retainTailTokens: 10000, stopLineTokens: 1 },
	})
	assert.equal(tailOnly.reason, 'retains-tail')
})

test('evaluateTransitionGuards allows a valid transition with all guards satisfied', () => {
	const verdict = evaluateTransitionGuards({
		nodes: NODES,
		transition: SPAN,
		accountedTokens: 500,
		policy: { minPrefixTokens: 100, retainTailTokens: 10, stopLineTokens: 1000 },
	})
	assert.deepEqual(verdict, {
		allowed: true,
		reason: 'ok',
		prefixTokens: 150,
		retainedTailTokens: 30,
	})
})
