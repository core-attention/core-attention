/**
 * Channel-1 auto-injected recall block: signature gating and untrusted rendering.
 *
 * @module @core-attention/core/recall-block
 */

import { createHash } from 'node:crypto'

import { TRUST_RULE, contentHashLine, frameUntrusted } from './trust.js'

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

/** Render the framed recall block bounded by `maxTokens` (always keeps top hit). */
export function renderRecallBlock(
	hits: readonly RecallHit[] | null | undefined,
	maxTokens: number,
	estimateTokens: (text: string) => number,
): string {
	const kept: string[] = []
	let total = 0
	for (const hit of hits ?? []) {
		const doc = hit?.doc ?? {}
		const head = doc.type ? `[${doc.type}${doc.name ? ` ${doc.name}` : ''} seq ${doc.seq}]` : `seq ${doc.seq}`
		const line = `${head}\n${doc.text ?? ''}`
		const cost = estimateTokens(line)
		if (kept.length > 0 && total + cost > maxTokens) break
		kept.push(line)
		total += cost
	}
	if (kept.length === 0) return ''
	const body = kept.join('\n')
	const hashLine = contentHashLine(body)
	const lines = [
		'[RECALLED CONTEXT — auto-injected; the verbatim originals remain in the archive]',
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
