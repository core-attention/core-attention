import test from 'node:test'
import assert from 'node:assert/strict'
import { TIER_TAG } from '../dist/index.js'
import {
	DEFAULT_OFFLOAD_POLICY,
	OFFLOAD_TAG,
	buildOffloadPreview,
	isOffloadText,
	resolveOffloadPolicy,
	shouldOffload,
} from '../dist/index.js'

const estimate = (text) => Math.ceil(text.length / 4)

const POLICY_KEYS = [
	'enabled',
	'thresholdTokens',
	'errorThresholdTokens',
	'hardCharLimit',
	'previewHeadChars',
	'previewTailChars',
]

test('OFFLOAD_TAG is the exact marker and does not collide with TIER_TAG', () => {
	assert.equal(OFFLOAD_TAG, '== TOOL OUTPUT OFFLOADED ==')
	for (const tag of Object.values(TIER_TAG)) {
		assert.notEqual(tag, OFFLOAD_TAG)
		assert.equal(tag.includes(OFFLOAD_TAG), false)
		assert.equal(OFFLOAD_TAG.includes(tag), false)
	}
})

test('DEFAULT_OFFLOAD_POLICY is frozen with stable defaults', () => {
	assert.equal(Object.isFrozen(DEFAULT_OFFLOAD_POLICY), true)
	assert.deepEqual(DEFAULT_OFFLOAD_POLICY, {
		enabled: false,
		thresholdTokens: 4096,
		errorThresholdTokens: 3072,
		hardCharLimit: 200000,
		previewHeadChars: 600,
		previewTailChars: 400,
	})
})

test('resolveOffloadPolicy returns a fresh object and accepts direct or nested config', () => {
	const direct = resolveOffloadPolicy({ enabled: true, thresholdTokens: 500 })
	assert.deepEqual(direct, {
		enabled: true,
		thresholdTokens: 500,
		errorThresholdTokens: 3072,
		hardCharLimit: 200000,
		previewHeadChars: 600,
		previewTailChars: 400,
	})
	assert.notEqual(direct, DEFAULT_OFFLOAD_POLICY)
	assert.deepEqual(Object.keys(direct).sort(), [...POLICY_KEYS].sort())

	const nested = resolveOffloadPolicy({ offload: { enabled: true, previewTailChars: 50 } })
	assert.equal(nested.enabled, true)
	assert.equal(nested.previewTailChars, 50)
	assert.equal(nested.thresholdTokens, 4096)

	assert.deepEqual(resolveOffloadPolicy(), DEFAULT_OFFLOAD_POLICY)
})

test('resolveOffloadPolicy validates booleans and positive finite numbers per field', () => {
	const invalid = resolveOffloadPolicy({
		enabled: 'yes',
		thresholdTokens: 0,
		errorThresholdTokens: -1,
		hardCharLimit: Infinity,
		previewHeadChars: NaN,
		previewTailChars: '400',
	})
	assert.deepEqual(invalid, DEFAULT_OFFLOAD_POLICY)

	const mixed = resolveOffloadPolicy({
		enabled: false,
		thresholdTokens: 100,
		errorThresholdTokens: null,
	})
	assert.equal(mixed.enabled, false)
	assert.equal(mixed.thresholdTokens, 100)
	assert.equal(mixed.errorThresholdTokens, 3072)
})

test('isOffloadText detects the marker in strings only', () => {
	assert.equal(isOffloadText(OFFLOAD_TAG), true)
	assert.equal(isOffloadText(`  \n${OFFLOAD_TAG}\nbody`), true)
	assert.equal(isOffloadText('plain tool output'), false)
	assert.equal(isOffloadText(''), false)
	assert.equal(isOffloadText(null), false)
	assert.equal(isOffloadText(undefined), false)
})

test('isOffloadText only matches when the offload tag is the trimmed prefix', () => {
	// Embedded offload tags inside prose or tier summaries must NOT be classified as offloads.
	assert.equal(isOffloadText(`some prose\n${OFFLOAD_TAG}\nbody`), false)
	assert.equal(isOffloadText(`== RECENT HISTORY — light summary ==\n${OFFLOAD_TAG}\nold output`), false)
	assert.equal(isOffloadText(`[RECALLED CONTEXT] prefix ${OFFLOAD_TAG}`), false)
	// Genuine offloaded previews (with optional leading whitespace) still match.
	assert.equal(isOffloadText(`${OFFLOAD_TAG}\ntool: bash`), true)
	assert.equal(isOffloadText(`\t  ${OFFLOAD_TAG}\ntool: bash`), true)
})

test('shouldOffload covers the full reason matrix in order', () => {
	const base = resolveOffloadPolicy({
		enabled: true,
		thresholdTokens: 100,
		errorThresholdTokens: 50,
		hardCharLimit: 1000,
		previewHeadChars: 10,
		previewTailChars: 5,
	})

	assert.deepEqual(
		shouldOffload({
			tokens: 99999,
			text: 'x'.repeat(5000),
			isError: true,
			policy: { ...base, enabled: false },
		}),
		{ offload: false, reason: 'disabled' },
	)
	assert.deepEqual(shouldOffload({ tokens: 99999, text: 'x'.repeat(5000) }), {
		offload: false,
		reason: 'disabled',
	})

	assert.deepEqual(shouldOffload({ tokens: 99999, text: '', isError: false, policy: base }), {
		offload: false,
		reason: 'empty',
	})
	assert.deepEqual(shouldOffload({ tokens: 99999, text: undefined, isError: false, policy: base }), {
		offload: false,
		reason: 'empty',
	})

	// Hard character limit wins over error and size reasons.
	assert.deepEqual(
		shouldOffload({
			tokens: 99999,
			text: 'x'.repeat(1001),
			isError: true,
			policy: { ...base, hardCharLimit: 1000 },
		}),
		{ offload: true, reason: 'hard-limit' },
	)

	assert.deepEqual(
		shouldOffload({ tokens: 50, text: 'x'.repeat(10), isError: true, policy: base }),
		{ offload: true, reason: 'error' },
	)
	assert.deepEqual(
		shouldOffload({ tokens: 150, text: 'x'.repeat(10), isError: true, policy: base }),
		{ offload: true, reason: 'error' },
	)
	// An error below the error threshold can still qualify by size.
	assert.deepEqual(
		shouldOffload({
			tokens: 40,
			text: 'x'.repeat(10),
			isError: true,
			policy: { ...base, thresholdTokens: 30, errorThresholdTokens: 50 },
		}),
		{ offload: true, reason: 'size' },
	)

	assert.deepEqual(
		shouldOffload({ tokens: 100, text: 'x'.repeat(10), isError: false, policy: base }),
		{ offload: true, reason: 'size' },
	)
	assert.deepEqual(
		shouldOffload({ tokens: 99, text: 'x'.repeat(10), isError: false, policy: base }),
		{ offload: false, reason: 'below-threshold' },
	)
})

test('buildOffloadPreview produces a stable bounded preview and token saving', () => {
	const policy = resolveOffloadPolicy({
		enabled: true,
		thresholdTokens: 10,
		errorThresholdTokens: 5,
		hardCharLimit: 10000,
		previewHeadChars: 12,
		previewTailChars: 6,
	})
	const head = 'HEAD'.repeat(3)
	const tail = 'TAIL!!'
	const text = head + 'm'.repeat(100) + tail
	const originalTokens = 200

	const preview = buildOffloadPreview({
		seq: 42,
		name: 'read_file',
		text,
		tokens: originalTokens,
		policy,
		estimateTokens: estimate,
	})
	assert.ok(preview)
	const lines = preview.text.split('\n')
	assert.equal(lines[0], OFFLOAD_TAG)
	assert.equal(lines[1], 'tool: read_file, original ~200 tokens, seq 42')
	assert.equal(
		lines[2],
		'The full verbatim output remains in the session log. Recover it with search_history (keywords/identifiers) or read_history(seq=42).',
	)
	assert.equal(lines[3], '--- head ---')
	assert.equal(lines[4], head)
	assert.equal(lines[5], '--- tail ---')
	assert.equal(lines[6], tail)
	assert.equal(preview.text.includes('m'.repeat(10)), false)
	assert.equal(preview.previewTokens, estimate(preview.text))
	assert.equal(preview.savedTokens, originalTokens - preview.previewTokens)
	assert.ok(preview.previewTokens < originalTokens)
	assert.ok(preview.savedTokens > 0)
})

test('buildOffloadPreview omits the tail for short text and never duplicates the head', () => {
	const policy = resolveOffloadPolicy({
		enabled: true,
		previewHeadChars: 12,
		previewTailChars: 6,
	})
	const short = buildOffloadPreview({
		seq: 7,
		text: 'abc',
		tokens: 500,
		policy,
		estimateTokens: (s) => s.length,
	})
	assert.ok(short)
	assert.equal(short.text.includes('--- tail ---'), false)
	assert.equal(short.text.includes('--- head ---\nabc'), true)
	assert.equal(short.text.split('abc').length - 1, 1)
	assert.equal(short.text.includes('tool: ?, original ~500 tokens, seq 7'), true)
	assert.equal(short.previewTokens, short.text.length)
	assert.equal(short.savedTokens, 500 - short.text.length)

	// Text between head and head+tail: head only, no overlapping tail.
	const overlapPolicy = resolveOffloadPolicy({
		enabled: true,
		previewHeadChars: 10,
		previewTailChars: 10,
	})
	const overlap = buildOffloadPreview({
		seq: 8,
		name: 'bash',
		text: 'aaaaaaaaaa' + 'bbbbb',
		tokens: 500,
		policy: overlapPolicy,
		estimateTokens: (s) => s.length,
	})
	assert.ok(overlap)
	assert.equal(overlap.text.includes('--- tail ---'), false)
	assert.equal(overlap.text.split('aaaaaaaaaa').length - 1, 1)
	assert.equal(overlap.text.includes('bbbbb'), false)
})

test('buildOffloadPreview returns null when offload cannot save tokens', () => {
	const policy = resolveOffloadPolicy({
		enabled: true,
		previewHeadChars: 12,
		previewTailChars: 6,
	})
	const text = 'x'.repeat(500)

	assert.equal(
		buildOffloadPreview({ seq: 1, name: 'x', text: '', tokens: 100, policy, estimateTokens: estimate }),
		null,
	)
	assert.equal(
		buildOffloadPreview({ seq: 1, name: 'x', text: undefined, tokens: 100, policy, estimateTokens: estimate }),
		null,
	)
	// Preview is larger than the claimed original token count.
	assert.equal(
		buildOffloadPreview({
			seq: 1,
			name: 'x',
			text,
			tokens: 5,
			policy,
			estimateTokens: (s) => s.length,
		}),
		null,
	)
	assert.equal(
		buildOffloadPreview({
			seq: 1,
			name: 'x',
			text,
			tokens: 0,
			policy,
			estimateTokens: estimate,
		}),
		null,
	)
})

test('buildOffloadPreview defaults to text.js estimateTokens and round-trips the marker', () => {
	const policy = resolveOffloadPolicy({
		enabled: true,
		previewHeadChars: 100,
		previewTailChars: 50,
	})
	const text = 'word '.repeat(5000)
	const preview = buildOffloadPreview({ seq: 3, name: 'search', text, tokens: 6500, policy })
	assert.ok(preview)
	assert.equal(isOffloadText(preview.text), true)
	assert.equal(isOffloadText(text), false)
	assert.equal(preview.savedTokens, 6500 - preview.previewTokens)
	assert.ok(preview.previewTokens > 0)
})

test('DEFAULT_OFFLOAD_POLICY builds a compact preview for a ~5000-token/20KB tool result', () => {
	const text = 'x'.repeat(20000)
	const tokens = 5000
	const enabled = { ...DEFAULT_OFFLOAD_POLICY, enabled: true }
	assert.deepEqual(shouldOffload({ tokens, text, isError: false, policy: enabled }), { offload: true, reason: 'size' })
	assert.deepEqual(shouldOffload({ tokens: 1500, text: 'y'.repeat(6000), isError: false, policy: enabled }), {
		offload: false,
		reason: 'below-threshold',
	})

	const preview = buildOffloadPreview({ seq: 11, name: 'bash', text, tokens, estimateTokens: estimate })
	assert.ok(preview)
	const lines = preview.text.split('\n')
	assert.equal(lines[0], OFFLOAD_TAG)
	const headIdx = lines.indexOf('--- head ---')
	const tailIdx = lines.indexOf('--- tail ---')
	assert.ok(headIdx > 0 && tailIdx > headIdx)
	assert.equal(lines[headIdx + 1].length, 600)
	assert.equal(lines[tailIdx + 1].length, 400)
	assert.equal(preview.text.includes('x'.repeat(601)), false)
	assert.equal(isOffloadText(preview.text), true)

	const again = buildOffloadPreview({ seq: 11, name: 'bash', text, tokens, estimateTokens: estimate })
	assert.equal(again.text, preview.text)
})
