import test from 'node:test'
import assert from 'node:assert/strict'
import {
	normalizeUsage,
	metricsFromRecord,
	summarizeMetrics,
} from '../dist/index.js'

test('normalizeUsage maps OpenAI shape with prompt_tokens_details.cached_tokens', () => {
	const normalized = normalizeUsage({
		prompt_tokens: 1000,
		completion_tokens: 200,
		prompt_tokens_details: { cached_tokens: 400 },
	})
	assert.deepEqual(normalized, {
		inputTokens: 1000,
		outputTokens: 200,
		cacheReadTokens: 400,
		cacheWriteTokens: 0,
		uncachedInputTokens: 600,
		cacheHitRate: 0.4,
	})
})

test('normalizeUsage maps Anthropic shape with cache read and write fields', () => {
	const normalized = normalizeUsage({
		input_tokens: 500,
		output_tokens: 100,
		cache_read_input_tokens: 250,
		cache_creation_input_tokens: 50,
	})
	assert.deepEqual(normalized, {
		inputTokens: 500,
		outputTokens: 100,
		cacheReadTokens: 250,
		cacheWriteTokens: 50,
		uncachedInputTokens: 250,
		cacheHitRate: 0.5,
	})
})

test('normalizeUsage accepts flat camelCase fields', () => {
	const normalized = normalizeUsage({
		inputTokens: 800,
		outputTokens: 80,
		cacheReadTokens: 200,
		cacheWriteTokens: 20,
	})
	assert.equal(normalized.inputTokens, 800)
	assert.equal(normalized.outputTokens, 80)
	assert.equal(normalized.cacheReadTokens, 200)
	assert.equal(normalized.cacheWriteTokens, 20)
	assert.equal(normalized.uncachedInputTokens, 600)
	assert.equal(normalized.cacheHitRate, 0.25)
})

test('normalizeUsage treats missing, null, negative and NaN fields as zero', () => {
	const empty = normalizeUsage({})
	assert.deepEqual(empty, {
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		uncachedInputTokens: 0,
		cacheHitRate: 0,
	})

	const junk = normalizeUsage({
		prompt_tokens: NaN,
		completion_tokens: -10,
		cache_read_input_tokens: -5,
		cache_creation_input_tokens: null,
	})
	assert.equal(junk.inputTokens, 0)
	assert.equal(junk.outputTokens, 0)
	assert.equal(junk.cacheReadTokens, 0)
	assert.equal(junk.cacheWriteTokens, 0)
	assert.equal(junk.cacheHitRate, 0)
})

test('normalizeUsage accepts numeric strings and rejects unparseable strings', () => {
	const parsed = normalizeUsage({
		prompt_tokens: '120',
		completion_tokens: '30',
		prompt_tokens_details: { cached_tokens: '60' },
	})
	assert.equal(parsed.inputTokens, 120)
	assert.equal(parsed.outputTokens, 30)
	assert.equal(parsed.cacheReadTokens, 60)
	assert.equal(parsed.cacheHitRate, 0.5)

	const unparseable = normalizeUsage({
		input_tokens: 'n/a',
		output_tokens: '',
		cache_read_input_tokens: 'Infinity',
	})
	assert.equal(unparseable.inputTokens, 0)
	assert.equal(unparseable.outputTokens, 0)
	assert.equal(unparseable.cacheReadTokens, 0)
})

test('normalizeUsage handles null and non-object input as zero', () => {
	for (const value of [null, undefined, 42, 'usage', []]) {
		const normalized = normalizeUsage(value)
		assert.equal(normalized.inputTokens, 0)
		assert.equal(normalized.outputTokens, 0)
		assert.equal(normalized.cacheReadTokens, 0)
		assert.equal(normalized.cacheWriteTokens, 0)
		assert.equal(normalized.cacheHitRate, 0)
	}
})

test('normalizeUsage rate is 0 when input is 0 and clamped at 1 when cache read exceeds input', () => {
	const zeroInput = normalizeUsage({ prompt_tokens: 0, cache_read_input_tokens: 50 })
	assert.equal(zeroInput.cacheHitRate, 0)
	assert.equal(zeroInput.uncachedInputTokens, 0)

	const over = normalizeUsage({ prompt_tokens: 100, cache_read_input_tokens: 150 })
	assert.equal(over.cacheHitRate, 1, 'rate is clamped to 1')
	assert.equal(over.uncachedInputTokens, 0, 'uncached floors at 0')
})

test('metricsFromRecord reads usage or metrics.usage and counts one request', () => {
	const fromUsage = metricsFromRecord({
		usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 25 } },
	})
	assert.equal(fromUsage.requests, 1)
	assert.equal(fromUsage.inputTokens, 100)
	assert.equal(fromUsage.cacheReadTokens, 25)
	assert.equal(fromUsage.cacheHitRate, 0.25)

	const fromMetrics = metricsFromRecord({
		metrics: { usage: { input_tokens: 40, output_tokens: 4 } },
	})
	assert.equal(fromMetrics.requests, 1)
	assert.equal(fromMetrics.inputTokens, 40)
	assert.equal(fromMetrics.outputTokens, 4)

	const flat = metricsFromRecord({ prompt_tokens: 10, completion_tokens: 2 })
	assert.equal(flat.requests, 1)
	assert.equal(flat.inputTokens, 10)

	const metadataOnly = metricsFromRecord({ id: 'evt_1', type: 'tool/result' })
	assert.equal(metadataOnly.requests, 0)
	assert.equal(metadataOnly.inputTokens, 0)

	assert.equal(metricsFromRecord(null).requests, 0)
})

test('summarizeMetrics aggregates mixed records, ignoring nulls and usage-less entries', () => {
	const summary = summarizeMetrics([
		{ usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } } },
		null,
		{ id: 'evt_meta' },
		{ metrics: { usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 250, cache_creation_input_tokens: 50 } } },
		{ usage: { inputTokens: 500, outputTokens: 50, cacheReadTokens: 350, cacheWriteTokens: 10 } },
		undefined,
	])

	assert.deepEqual(summary, {
		requests: 3,
		inputTokens: 2000,
		outputTokens: 350,
		cacheReadTokens: 1000,
		cacheWriteTokens: 60,
		uncachedInputTokens: 1000,
		cacheHitRate: 0.5,
	})
})

test('summarizeMetrics of empty input or only nulls is all zero', () => {
	const empty = summarizeMetrics([])
	assert.deepEqual(empty, {
		requests: 0,
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		uncachedInputTokens: 0,
		cacheHitRate: 0,
	})
	assert.deepEqual(summarizeMetrics([null, undefined, { id: 'x' }]), empty)
	assert.deepEqual(summarizeMetrics(null), empty)
})

test('summarizeMetrics clamps aggregate hit rate at 1 and ignores negative totals', () => {
	const summary = summarizeMetrics([
		{ usage: { input_tokens: 100, cache_read_input_tokens: 120 } },
		{ usage: { input_tokens: 300, cache_read_input_tokens: -50, output_tokens: -1 } },
	])
	assert.equal(summary.requests, 2)
	assert.equal(summary.inputTokens, 400)
	assert.equal(summary.cacheReadTokens, 120)
	assert.equal(summary.outputTokens, 0)
	assert.equal(summary.cacheHitRate, 0.3)
	assert.equal(summary.uncachedInputTokens, 280)

	const clamped = summarizeMetrics([
		{ usage: { input_tokens: 50, cache_read_input_tokens: 100 } },
	])
	assert.equal(clamped.cacheHitRate, 1)
	assert.equal(clamped.uncachedInputTokens, 0)
})
