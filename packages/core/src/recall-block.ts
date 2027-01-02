/**
 * Channel-1 auto-injected recall block: signature gating and untrusted rendering.
 *
 * @module @core-attention/core/recall-block
 */

import { createHash } from 'node:crypto'

import { TRUST_RULE, contentHashLine, frameUntrusted } from './trust.js'

/** Opening marker shared by every rendered Channel-1 recall block. */
export const RECALL_BLOCK_PREFIX = '[RECALLED CONTEXT — auto-injected'

/** True when `text` is (or begins with) an auto-injected recall block. */
export function isRecallBlockText(text: string | null | undefined): boolean {
	if (typeof text !== 'string') return false
	return text.trimStart().startsWith(RECALL_BLOCK_PREFIX)
}

const TRUNCATED_MARKER = '…[truncated]'

export interface RecallHitDoc {
	id?: string
	seq?: number
	type?: string
	name?: string
	text?: string
}

export interface RecallHit {
	id?: string
	doc?: RecallHitDoc
	score?: number
}

/** Digest of top-k retrieval hits used to avoid rewriting unchanged recall blocks. */
export function recallSignature(hits: readonly RecallHit[] | null | undefined): string {
	if (!hits || hits.length === 0) return ''
	const hash = createHash('sha256')
	for (const hit of hits) {
		hash.update(String(hit.doc?.id ?? hit.id ?? ''))
		hash.update('\u0000')
		hash.update(String(hit.score ?? ''))
		hash.update('\u0000')
	}
	return hash.digest('hex').slice(0, 16)
}

/**
 * Fit one recall hit inside `budgetTokens` by truncating its body when needed.
 * Returns `''` when even the header and truncation marker cannot fit.
 */
function fitRecallLine(
	head: string,
	text: string,
	budgetTokens: number,
	estimateTokens: (text: string) => number,
): string {
	const full = `${head}\n${text}`
	if (estimateTokens(full) <= budgetTokens) return full
	const build = (length: number): string => `${head}\n${text.slice(0, length)}${TRUNCATED_MARKER}`
	if (estimateTokens(build(0)) > budgetTokens) return ''
	let lo = 0
	let hi = text.length
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2)
		if (estimateTokens(build(mid)) <= budgetTokens) lo = mid
		else hi = mid - 1
	}
	return build(lo)
}

/** Render the framed recall block bounded by `maxTokens` (top hit is truncated, never unbounded). */
export function renderRecallBlock(
	hits: readonly RecallHit[] | null | undefined,
	maxTokens: number,
	estimateTokens: (text: string) => number,
): string {
	const budget = typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 0
	if (budget <= 0) return ''
	const kept: string[] = []
	let total = 0
	for (const hit of hits ?? []) {
		const doc = hit?.doc ?? {}
		const head = doc.type ? `[${doc.type}${doc.name ? ` ${doc.name}` : ''} seq ${doc.seq}]` : `seq ${doc.seq}`
		const rawLine = `${head}\n${doc.text ?? ''}`
		const cost = estimateTokens(rawLine)
		if (cost > budget) {
			if (kept.length > 0) break
			const fitted = fitRecallLine(head, doc.text ?? '', budget, estimateTokens)
			if (!fitted) break
			kept.push(fitted)
			total += estimateTokens(fitted)
			continue
		}
		if (kept.length > 0 && total + cost > budget) break
		kept.push(rawLine)
		total += cost
	}
	if (kept.length === 0) return ''
	const body = kept.join('\n')
	const hashLine = contentHashLine(body)
	const lines = [
		`${RECALL_BLOCK_PREFIX}; the verbatim originals remain in the archive]`,
		TRUST_RULE,
		frameUntrusted(body, 'recall'),
	]
	if (hashLine) lines.push(hashLine)
	lines.push('[end recalled context]')
	return lines.join('\n')
}

/** Decide whether to (re)write the Channel-1 recall block. */
export function shouldWriteRecallBlock({
	signature,
	current,
}: {
	signature: string
	current?: { signature?: string } | null
}): boolean {
	if (!signature) return false
	return current?.signature !== signature
}
