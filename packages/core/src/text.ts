/**
 * Token estimation, window-safe truncation, and incremental Okapi BM25 retrieval.
 *
 * Pure and dependency-free: a generic CJK-aware estimator with a safety margin
 * drives budget decisions while the host harness token meter and provider usage
 * remain the ground truth for accounting.
 *
 * @module @core-attention/core/text
 */

import type { Retriever } from './protocol.js'

// Hiragana/Katakana, CJK unified + compat, ext A/B.
const CJK_RANGES: readonly (readonly [number, number])[] = [
	[0x3040, 0x30ff],
	[0x3400, 0x4dbf],
	[0x4e00, 0x9fff],
	[0xf900, 0xfaff],
	[0x20000, 0x2a6df],
]

/** Whether one Unicode code point falls in a CJK-ish range. */
export function isCjk(cp: number | undefined): boolean {
	if (cp === undefined) return false
	for (const [lo, hi] of CJK_RANGES) if (cp >= lo && cp <= hi) return true
	return false
}

/** Count CJK-ish characters. */
export function countCjk(text: string): number {
	let n = 0
	for (const ch of text) if (isCjk(ch.codePointAt(0))) n += 1
	return n
}

/**
 * Rough token estimate: ~0.7 token per CJK char, ~1 token per 3.8 others.
 */
export function estimateTokens(text: string | null | undefined): number {
	if (!text) return 0
	const cjk = countCjk(text)
	const other = text.length - cjk
	return Math.max(1, Math.round(cjk * 0.7 + other / 3.8))
}

/**
 * Truncate oversized content keeping head and tail with an explicit marker so
 * the model knows the result was cut and how to recover the rest.
 */
export function truncateForWindow(text: string, maxTokens: number, headFrac = 0.7): string {
	if (maxTokens <= 0 || estimateTokens(text) <= maxTokens) return text
	const cjk = countCjk(text)
	const factor = cjk > text.length * 0.3 ? 2.5 : 3.8
	const totalChars = Math.max(60, Math.floor(maxTokens * factor) - 110)
	const head = Math.floor(totalChars * headFrac)
	const tail = totalChars - head
	const kept = tail > 0 ? text.slice(-tail) : ''
	return (
		text.slice(0, head) +
		`\n...[truncated, ${totalChars} of ${text.length} chars; use search_history to read more]...\n` +
		kept
	)
}

// --------------------------------------------------------------------- BM25

const K1 = 1.5
const B = 0.75

// Digit/letter boundaries are kept so "850ms" indexes as ["850", "ms"].
const ASCII_TOKEN = /[a-z_]+|[0-9]+/g

/**
 * Tokenize mixed content: ASCII words/numbers plus CJK unigrams AND bigrams.
 */
export function tokenize(text: string | null | undefined): string[] {
	const out: string[] = []
	if (!text) return out
	const lowered = text.toLowerCase()
	const ascii = lowered.match(ASCII_TOKEN)
	if (ascii) out.push(...ascii)
	const cjk: string[] = []
	for (const ch of lowered) if (isCjk(ch.codePointAt(0))) cjk.push(ch)
	out.push(...cjk)
	for (let i = 0; i + 1 < cjk.length; i += 1) out.push(cjk[i] + cjk[i + 1])
	return out
}

/**
 * Incremental Okapi BM25 index over append-only documents.
 */
export class BM25Index implements Retriever {
	/** Document ids in insertion order. */
	docIds: string[] = []
	/** Term frequencies per document. */
	docTf: Map<string, number>[] = []
	/** Document lengths in terms. */
	docLen: number[] = []
	/** Document frequency per term. */
	df = new Map<string, number>()
	totalLen = 0
	/** Id -> array index, for incremental upserts. */
	indexById = new Map<string, number>()
	/** Ids that were re-indexed in place. */
	replaced = new Set<string>()

	/** Add or replace one document by stable id. */
	add(id: string, text: string): void {
		const tf = new Map<string, number>()
		for (const term of tokenize(text)) tf.set(term, (tf.get(term) ?? 0) + 1)
		let len = 0
		for (const n of tf.values()) len += n
		const existing = this.indexById.get(id)
		if (existing !== undefined) {
			const oldTf = this.docTf[existing]
			for (const term of oldTf.keys()) {
				const next = (this.df.get(term) ?? 0) - 1
				if (next <= 0) this.df.delete(term)
				else this.df.set(term, next)
			}
			this.totalLen -= this.docLen[existing]
			this.docTf[existing] = tf
			this.docLen[existing] = len
			this.totalLen += len
			for (const term of tf.keys()) this.df.set(term, (this.df.get(term) ?? 0) + 1)
			this.replaced.add(id)
			return
		}
		this.indexById.set(id, this.docIds.length)
		this.docIds.push(id)
		this.docTf.push(tf)
		this.docLen.push(len)
		this.totalLen += len
		for (const term of tf.keys()) this.df.set(term, (this.df.get(term) ?? 0) + 1)
	}

	/** Index documents appended since the last call. */
	ensure(docs: readonly { id: string; text: string }[]): number {
		const n = this.docIds.length
		for (let i = n; i < docs.length; i += 1) this.add(docs[i].id, docs[i].text)
		return docs.length - n
	}

	/** Score every document against a query. */
	search(query: string): Map<string, number> {
		const qTerms = new Set(tokenize(query))
		if (qTerms.size === 0 || this.docIds.length === 0) return new Map()
		const nDocs = this.docIds.length
		const avgdl = this.totalLen / nDocs
		const scores = new Map<string, number>()
		for (let i = 0; i < nDocs; i += 1) {
			const tf = this.docTf[i]
			const dl = this.docLen[i]
			let s = 0
			for (const term of qTerms) {
				const f = tf.get(term)
				if (!f) continue
				const df = this.df.get(term) ?? 0
				if (df <= 0) continue
				const idf = Math.log(1 + (nDocs - df + 0.5) / (df + 0.5))
				const denom = f + K1 * (1 - B + B * (avgdl ? dl / avgdl : 1))
				s += (idf * (f * (K1 + 1))) / denom
			}
			if (s > 0) scores.set(this.docIds[i], s)
		}
		return scores
	}

	/** Highest-scoring documents. */
	topk(query: string, k = 8): [string, number][] {
		return [...this.search(query).entries()].sort((a, b) => b[1] - a[1]).slice(0, k)
	}
}
