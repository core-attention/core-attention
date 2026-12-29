/**
 * Cache/cost metrics normalization shared by the session ledger and benchmarks.
 *
 * Accepts OpenAI-, Anthropic-, DeepSeek- (`prompt_cache_hit_tokens`), and camelCase usage shapes.
 *
 * @module @core-attention/core/metrics
 */

export interface NormalizedUsage {
	inputTokens: number
	outputTokens: number
	cacheReadTokens: number
	cacheWriteTokens: number
	uncachedInputTokens: number
	cacheHitRate: number
}

export interface SummarizedMetrics extends NormalizedUsage {
	requests: number
}

function nonNeg(value: unknown): number {
	if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : 0
	if (typeof value === 'string') {
		const trimmed = value.trim()
		if (trimmed === '') return 0
		const parsed = Number(trimmed)
		return Number.isFinite(parsed) ? Math.max(0, parsed) : 0
	}
	return 0
}

function pick(usage: Record<string, unknown>, keys: readonly string[]): unknown {
	for (const key of keys) {
		const value = usage[key]
		if (value != null) return value
	}
	return 0
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object'
}

/** Normalize one provider usage object into finite non-negative counters. */
export function normalizeUsage(usage: unknown): NormalizedUsage {
	if (!isObject(usage)) {
		return {
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			uncachedInputTokens: 0,
			cacheHitRate: 0,
		}
	}

	const rawInputTokens = nonNeg(pick(usage, ['prompt_tokens', 'input_tokens', 'inputTokens']))
	const outputTokens = nonNeg(pick(usage, ['completion_tokens', 'output_tokens', 'outputTokens']))

	const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {}
	const cacheReadRaw =
		usage.cache_read_input_tokens ??
		details.cached_tokens ??
		usage.prompt_cache_hit_tokens ??
		usage.cached_tokens ??
		usage.cacheReadTokens ??
		0
	const cacheWriteRaw =
		usage.cache_creation_input_tokens ?? usage.cacheWriteTokens ?? 0

	const cacheReadTokens = nonNeg(cacheReadRaw)
	const cacheWriteTokens = nonNeg(cacheWriteRaw)
	const totalTokens = nonNeg(pick(usage, ['total_tokens', 'totalTokens']))

	// Some adapters (e.g. pi-ai / DSH dsh-llm) report `inputTokens` as UNCAHCED input
	// and set `totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens`.
	// Detect that exclusive shape accurately when `totalTokens` matches the sum and
	// `cacheReadTokens + cacheWriteTokens > 0`, while preserving inclusive OpenAI/flat shapes.
	const isExclusiveInput =
		totalTokens > 0 &&
		cacheReadTokens + cacheWriteTokens > 0 &&
		Math.abs(rawInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens - totalTokens) <= 2

	const inputTokens = isExclusiveInput
		? rawInputTokens + cacheReadTokens + cacheWriteTokens
		: rawInputTokens
	const uncachedInputTokens = isExclusiveInput
		? rawInputTokens
		: Math.max(0, inputTokens - cacheReadTokens)
	const cacheHitRate = inputTokens > 0 ? Math.min(1, cacheReadTokens / inputTokens) : 0

	return {
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		uncachedInputTokens,
		cacheHitRate,
	}
}

const USAGE_KEYS = [
	'prompt_tokens',
	'input_tokens',
	'inputTokens',
	'completion_tokens',
	'output_tokens',
	'outputTokens',
	'cache_read_input_tokens',
	'cache_creation_input_tokens',
	'prompt_cache_hit_tokens',
	'cached_tokens',
	'prompt_tokens_details',
	'cacheReadTokens',
	'cacheWriteTokens',
] as const

function hasUsageKeys(value: unknown): boolean {
	if (!isObject(value)) return false
	return USAGE_KEYS.some((key) => value[key] != null)
}

/** Extract one record's normalized usage with `requests: 1` when present. */
export function metricsFromRecord(record: unknown): SummarizedMetrics {
	if (!isObject(record)) return { ...normalizeUsage(null), requests: 0 }

	const metricsField = isObject(record.metrics) ? record.metrics : null
	const candidate = isObject(record.usage)
		? record.usage
		: metricsField && isObject(metricsField.usage)
			? metricsField.usage
			: metricsField ?? record

	const present = isObject(record.usage) || hasUsageKeys(candidate)
	return {
		...normalizeUsage(candidate),
		requests: present ? 1 : 0,
	}
}

/** Aggregate normalized metrics across a list of records. */
export function summarizeMetrics(records: Iterable<unknown> | null | undefined): SummarizedMetrics {
	let requests = 0
	let inputTokens = 0
	let outputTokens = 0
	let cacheReadTokens = 0
	let cacheWriteTokens = 0

	for (const record of records ?? []) {
		if (!isObject(record)) continue
		const metricsField = isObject(record.metrics) ? record.metrics : null
		const candidate = isObject(record.usage)
			? record.usage
			: metricsField && isObject(metricsField.usage)
				? metricsField.usage
				: metricsField ?? record
		if (!isObject(record.usage) && !hasUsageKeys(candidate)) continue

		const normalized = normalizeUsage(candidate)
		requests += 1
		inputTokens += normalized.inputTokens
		outputTokens += normalized.outputTokens
		cacheReadTokens += normalized.cacheReadTokens
		cacheWriteTokens += normalized.cacheWriteTokens
	}

	const uncachedInputTokens = Math.max(0, inputTokens - cacheReadTokens)
	const cacheHitRate = inputTokens > 0 ? Math.min(1, cacheReadTokens / inputTokens) : 0

	return {
		requests,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		uncachedInputTokens,
		cacheHitRate,
	}
}
