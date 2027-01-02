/**
 * Pure ingress-offload policy: decide whether an oversized tool result should be
 * replaced by a bounded preview checkpoint before the model sees it again.
 *
 * @module @core-attention/core/offload
 */

import { estimateTokens as defaultEstimateTokens } from './text.js'

/** Marker line distinguishing offloaded tool previews from pyramid tier summaries. */
export const OFFLOAD_TAG = '== TOOL OUTPUT OFFLOADED =='

export interface OffloadPolicy {
	enabled: boolean
	thresholdTokens: number
	errorThresholdTokens: number
	hardCharLimit: number
	previewHeadChars: number
	previewTailChars: number
}

export const DEFAULT_OFFLOAD_POLICY: Readonly<OffloadPolicy> = Object.freeze({
	enabled: false,
	thresholdTokens: 4096,
	errorThresholdTokens: 3072,
	hardCharLimit: 200000,
	previewHeadChars: 600,
	previewTailChars: 400,
})

const OFFLOAD_KEYS = [
	'enabled',
	'thresholdTokens',
	'errorThresholdTokens',
	'hardCharLimit',
	'previewHeadChars',
	'previewTailChars',
] as const

export function resolveOffloadPolicy(
	config: Record<string, unknown> | Partial<OffloadPolicy> | undefined = {},
	defaults: OffloadPolicy = DEFAULT_OFFLOAD_POLICY,
): OffloadPolicy {
	const raw = config as Record<string, unknown> | undefined
	const source = ((raw && typeof raw.offload === 'object' && raw.offload !== null ? raw.offload : raw) ??
		{}) as Record<string, unknown>
	const base = defaults ?? DEFAULT_OFFLOAD_POLICY
	const policy: OffloadPolicy = { ...DEFAULT_OFFLOAD_POLICY }

	for (const key of OFFLOAD_KEYS) {
		if (key === 'enabled') {
			const fallback = typeof base.enabled === 'boolean' ? base.enabled : DEFAULT_OFFLOAD_POLICY.enabled
			const value = source.enabled
			policy.enabled = typeof value === 'boolean' ? value : fallback
		} else {
			const rawDefault = base[key]
			const fallback =
				typeof rawDefault === 'number' && Number.isFinite(rawDefault) && rawDefault > 0
					? rawDefault
					: DEFAULT_OFFLOAD_POLICY[key]
			const value = source[key]
			policy[key] = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
		}
	}
	return policy
}

/** Whether a text is an offloaded preview (anchor must start the trimmed text). */
export function isOffloadText(text: unknown): boolean {
	return typeof text === 'string' && text.trimStart().startsWith(OFFLOAD_TAG)
}

export type OffloadDecisionReason =
	| 'disabled'
	| 'empty'
	| 'hard-limit'
	| 'error'
	| 'size'
	| 'below-threshold'

export interface OffloadDecision {
	offload: boolean
	reason: OffloadDecisionReason
}

/** Decide whether one tool result should be offloaded at ingress. */
export function shouldOffload({
	tokens,
	text,
	isError,
	policy = DEFAULT_OFFLOAD_POLICY,
}: {
	tokens: number
	text: string
	isError?: boolean
	policy?: OffloadPolicy
}): OffloadDecision {
	const p = policy ?? DEFAULT_OFFLOAD_POLICY
	if (!p.enabled) return { offload: false, reason: 'disabled' }
	if (typeof text !== 'string' || text.length === 0) return { offload: false, reason: 'empty' }
	if (text.length > p.hardCharLimit) return { offload: true, reason: 'hard-limit' }
	const tokenCount = typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : 0
	if (isError && tokenCount >= p.errorThresholdTokens) return { offload: true, reason: 'error' }
	if (tokenCount >= p.thresholdTokens) return { offload: true, reason: 'size' }
	return { offload: false, reason: 'below-threshold' }
}

export interface OffloadPreview {
	text: string
	previewTokens: number
	savedTokens: number
}

/** Build the deterministic bounded preview checkpoint for an oversized tool result. */
export function buildOffloadPreview({
	seq,
	name,
	text,
	tokens,
	policy = DEFAULT_OFFLOAD_POLICY,
	estimateTokens,
}: {
	seq: number | string | null | undefined
	name?: string | null
	text: string
	tokens?: number
	policy?: OffloadPolicy
	estimateTokens?: (input: string) => number
}): OffloadPreview | null {
	if (typeof text !== 'string' || text.length === 0) return null
	const p = policy ?? DEFAULT_OFFLOAD_POLICY
	const estimate = typeof estimateTokens === 'function' ? estimateTokens : defaultEstimateTokens
	const originalTokens = typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : estimate(text)
	if (originalTokens <= 0) return null

	const headChars =
		typeof p.previewHeadChars === 'number' && Number.isFinite(p.previewHeadChars) && p.previewHeadChars > 0
			? Math.floor(p.previewHeadChars)
			: 0
	const tailChars =
		typeof p.previewTailChars === 'number' && Number.isFinite(p.previewTailChars) && p.previewTailChars > 0
			? Math.floor(p.previewTailChars)
			: 0

	const head = text.length <= headChars ? text : text.slice(0, headChars)
	const tail = tailChars > 0 && text.length > headChars + tailChars ? text.slice(-tailChars) : ''

	const toolName = name == null || name === '' ? '?' : String(name)
	const seqLabel = seq == null ? '?' : String(seq)
	const lines = [
		OFFLOAD_TAG,
		`tool: ${toolName}, original ~${originalTokens} tokens, seq ${seqLabel}`,
		`The full verbatim output remains in the session log. Recover it with search_history (keywords/identifiers) or read_history(seq=${seqLabel}).`,
		'--- head ---',
		head,
	]
	if (tail) lines.push('--- tail ---', tail)
	const preview = lines.join('\n')
	const previewTokens = estimate(preview)
	if (!Number.isFinite(previewTokens) || previewTokens >= originalTokens) return null
	return { text: preview, previewTokens, savedTokens: originalTokens - previewTokens }
}
