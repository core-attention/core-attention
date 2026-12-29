/**
 * Harness-agnostic session-log index: incremental BM25 (or pluggable Retriever)
 * biased by recency × event-type salience, plus verbatim `readHistory`.
 *
 * @module @core-attention/runtime/log-index
 */

import { BM25Index, isOffloadText, truncateForWindow } from '@core-attention/core'
import type { CanonicalEvent, Retriever, RetrieverFactory, RetrieverMatch, SessionLogPort } from '@core-attention/core'

export const EXCERPT_CHARS = 700
export const RESULT_CAP_TOKENS = 6000
export const READ_HISTORY_MAX_COUNT = 5
export const READ_HISTORY_DEFAULT_TOKENS = 6000

/** Tools whose calls/results are meta-recall traffic rather than primary session content. */
export const NON_INDEXED_TOOLS = new Set<string>(['search_history', 'read_history', 'window_status'])

export const INDEXED_EVENTS = new Set<string>([
	'user/message',
	'assistant/message',
	'tool/result',
	'tool/call',
	'developer/message',
])

export const EVENT_IMPORTANCE: Readonly<Record<string, number>> = Object.freeze({
	'user/message': 1,
	'developer/message': 1,
	'assistant/message': 0.8,
	'system/message': 0.6,
	'tool/call': 0.5,
	'tool/result': 0.4,
})

export const DEFAULT_IMPORTANCE = 0.5
export const DEFAULT_SALIENCE_WEIGHT = 0.35
export const DEFAULT_HALF_LIFE_SEQS = 512

function numberOr(value: unknown, fallback: number, positive = false): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
	if (positive ? value <= 0 : value < 0) return fallback
	return value
}

/** Render one canonical event into searchable text. */
export function renderCanonicalEventText(event: CanonicalEvent): string {
	if (event.kind === 'tool/call') {
		return `${event.name ?? 'tool'}(${event.arguments ?? ''})`
	}
	if (!event.text) return ''
	if (event.kind === 'tool/result') {
		const callId = event.callId ?? ''
		return `tool result ${callId}\n${event.text}`
	}
	return event.text
}

export interface IndexedDoc {
	id: string
	seq: number
	type: string
	name?: string
	text: string
}

export interface RankedHit {
	doc: IndexedDoc
	score: number
	bm25: number
	salience: number
}

interface SessionIndexState {
	index: Retriever
	scannedTo: number
	docs: IndexedDoc[]
}

export interface LogIndexOptions {
	salienceWeight?: number
	halfLifeSeqs?: number
	retrieverFactory?: RetrieverFactory
}

function isThenable<T = unknown>(value: unknown): value is PromiseLike<T> {
	return (
		value !== null &&
		(typeof value === 'object' || typeof value === 'function') &&
		typeof (value as { then?: unknown }).then === 'function'
	)
}

/** Resolve a retriever's result, awaiting it when the implementation is async. */
async function awaitSearchResult(
	result: ReturnType<Retriever['search']>,
): Promise<Map<string, number> | RetrieverMatch[]> {
	if (isThenable<Map<string, number> | RetrieverMatch[]>(result)) return await result
	return result
}

function normalizeSearchResult(result: Map<string, number> | RetrieverMatch[]): [string, number][] {
	if (result instanceof Map) return [...result.entries()]
	if (Array.isArray(result)) {
		const out: [string, number][] = []
		for (const item of result) {
			if (item && typeof item.id === 'string' && typeof item.score === 'number' && item.score > 0) {
				out.push([item.id, item.score])
			}
		}
		return out
	}
	return []
}

/**
 * Incremental per-session retriever over {@link SessionLogPort}.
 */
export class LogIndex {
	readonly salienceWeight: number
	readonly halfLifeSeqs: number
	readonly retrieverFactory: RetrieverFactory
	readonly sessions = new Map<string, SessionIndexState>()

	constructor(options: LogIndexOptions = {}) {
		this.salienceWeight = numberOr(options.salienceWeight, DEFAULT_SALIENCE_WEIGHT)
		this.halfLifeSeqs = numberOr(options.halfLifeSeqs, DEFAULT_HALF_LIFE_SEQS, true)
		const factory = options.retrieverFactory ?? (() => new BM25Index())
		if (typeof factory !== 'function') {
			throw new TypeError('options.retrieverFactory must be a function returning a retriever')
		}
		this.retrieverFactory = factory
	}

	docsFor(log: SessionLogPort): IndexedDoc[] {
		return this.sessions.get(String(log.id))?.docs ?? []
	}

	ensure(log: SessionLogPort): SessionIndexState {
		const state = this._stateFor(log)
		const total = Number(log.length)
		for (const doc of this._pendingDocs(log, state, total)) {
			state.docs.push(doc)
			const added = state.index.add(doc.id, doc.text)
			if (isThenable(added)) {
				// Async retriever used through the sync API: attaching a handler
				// ensures a rejected promise never surfaces as unhandled.
				void added.then(undefined, () => {})
			}
		}
		state.scannedTo = total
		return state
	}

	/**
	 * Await-aware counterpart to {@link ensure}. Indexes every newly appended
	 * event, awaiting each `add` in order when the retriever is asynchronous.
	 */
	async ensureAsync(log: SessionLogPort): Promise<SessionIndexState> {
		const state = this._stateFor(log)
		const total = Number(log.length)
		for (const doc of this._pendingDocs(log, state, total)) {
			state.docs.push(doc)
			await state.index.add(doc.id, doc.text)
		}
		state.scannedTo = total
		return state
	}

	search(log: SessionLogPort, query: string, k = 8): RankedHit[] {
		const state = this.ensure(log)
		const raw = state.index.search(query, k * 4)
		if (isThenable<Map<string, number> | RetrieverMatch[]>(raw)) {
			// Async retriever searched through the sync API cannot yield hits.
			void raw.then(undefined, () => {})
			return []
		}
		return this._rank(state, normalizeSearchResult(raw), k)
	}

	/**
	 * Await-aware counterpart to {@link search}: indexes pending events, awaits
	 * the retriever when async, and applies the same recency × importance
	 * salience ranking as {@link search}.
	 */
	async searchAsync(log: SessionLogPort, query: string, k = 8): Promise<RankedHit[]> {
		const state = await this.ensureAsync(log)
		const result = await awaitSearchResult(state.index.search(query, k * 4))
		return this._rank(state, normalizeSearchResult(result), k)
	}

	forget(sessionId: string): void {
		const key = String(sessionId)
		const state = this.sessions.get(key)
		if (state !== undefined) {
			try {
				state.index.dispose?.()
			} catch {
				// Lifecycle cleanup must never prevent state eviction.
			}
		}
		this.sessions.delete(key)
	}

	private _stateFor(log: SessionLogPort): SessionIndexState {
		const id = String(log.id)
		let state = this.sessions.get(id)
		if (state === undefined) {
			state = { index: this.retrieverFactory(), scannedTo: 0, docs: [] }
			this.sessions.set(id, state)
		}
		return state
	}

	/** Collect indexable docs for events appended past `state.scannedTo`. */
	private _pendingDocs(log: SessionLogPort, state: SessionIndexState, total: number): IndexedDoc[] {
		const out: IndexedDoc[] = []
		for (let seq = state.scannedTo; seq < total; seq += 1) {
			const event = log.eventAt(seq)
			if (!event || !INDEXED_EVENTS.has(event.kind)) continue
			if ((event.kind === 'tool/call' || event.kind === 'tool/result') && event.name && NON_INDEXED_TOOLS.has(event.name)) {
				continue
			}
			const text = renderCanonicalEventText(event)
			if (!text || isOffloadText(text)) continue
			out.push({ id: String(seq), seq, type: event.kind, name: event.name, text })
		}
		return out
	}

	private _rank(state: SessionIndexState, entries: [string, number][], k: number): RankedHit[] {
		if (entries.length === 0) return []
		const byId = new Map(state.docs.map((doc) => [doc.id, doc]))
		const newestSeq = Number.isFinite(state.scannedTo) ? Math.max(0, state.scannedTo - 1) : 0
		const ranked: RankedHit[] = []
		for (const [id, bm25] of entries) {
			const doc = byId.get(id)
			if (doc === undefined) continue
			const recency = Math.exp(-(newestSeq - doc.seq) / this.halfLifeSeqs)
			const importance = EVENT_IMPORTANCE[doc.type] ?? DEFAULT_IMPORTANCE
			const salience = recency * importance
			ranked.push({ doc, score: bm25 * (1 + this.salienceWeight * salience), bm25, salience })
		}
		return ranked.sort((a, b) => b.score - a.score).slice(0, k)
	}
}

/** Build a bounded excerpt centred on the first query-term occurrence. */
export function excerpt(text: string, query: string): string {
	if (text.length <= EXCERPT_CHARS) return text
	const lowered = text.toLowerCase()
	let at = -1
	for (const term of new Set(query.toLowerCase().split(/\s+/))) {
		if (term.length < 2) continue
		const found = lowered.indexOf(term)
		if (found !== -1 && (at === -1 || found < at)) at = found
	}
	if (at === -1) return `${text.slice(0, EXCERPT_CHARS)}…`
	const start = Math.max(0, at - Math.floor(EXCERPT_CHARS / 3))
	return `${start > 0 ? '…' : ''}${text.slice(start, start + EXCERPT_CHARS)}…`
}

/** Render search hits as text output for `search_history`. */
export function renderHits(query: string, hits: readonly RankedHit[]): string {
	if (hits.length === 0) {
		return `No matches for ${JSON.stringify(query)} in the session log. The log contains every message ever exchanged, including content tiered out of your window, so try a different term: a distinctive identifier, path, number or error string works better than a full sentence.`
	}
	const lines = [
		`${hits.length} verbatim match(es) for ${JSON.stringify(query)} in the full session log. Source positions are session sequence numbers, oldest first.`,
	]
	for (const { doc, score } of hits) {
		const label = doc.type === 'tool/call' || doc.type === 'tool/result' ? ` tool=${doc.name ?? '?'}` : ''
		lines.push(`\n--- seq ${doc.seq} [${doc.type}${label}] score=${score.toFixed(2)} ---`)
		lines.push(excerpt(doc.text, query))
	}
	return truncateForWindow(lines.join('\n'), RESULT_CAP_TOKENS)
}

/** Read one or more events verbatim by sequence number from {@link SessionLogPort}. */
export function readHistory(
	log: SessionLogPort,
	{ seq, count = 1, maxTokens = READ_HISTORY_DEFAULT_TOKENS }: { seq: number; count?: number; maxTokens?: number },
): { text: string; seqs: number[] } {
	if (typeof seq !== 'number' || !Number.isFinite(seq) || !Number.isInteger(seq) || seq < 0) {
		throw new TypeError(`readHistory requires a finite non-negative integer seq (got ${String(seq)})`)
	}
	if (typeof count !== 'number' || !Number.isFinite(count) || !Number.isInteger(count) || count < 1) {
		throw new TypeError(`readHistory requires a finite integer count >= 1 (got ${String(count)})`)
	}
	if (typeof maxTokens !== 'number' || !Number.isFinite(maxTokens) || maxTokens <= 0) {
		throw new TypeError(`readHistory requires a positive finite maxTokens (got ${String(maxTokens)})`)
	}
	const limit = Math.min(count, READ_HISTORY_MAX_COUNT)
	const total = Number(log?.length)
	const blocks: string[] = []
	const seqs: number[] = []
	for (let s = seq; s < seq + limit && s < total; s += 1) {
		const event = log.eventAt(s)
		if (!event || typeof event !== 'object') continue
		seqs.push(s)
		const isTool = event.kind === 'tool/call' || event.kind === 'tool/result'
		const label = isTool && event.name ? ` tool=${event.name}` : ''
		const text = renderCanonicalEventText(event)
		blocks.push(`\n--- seq ${s} [${event.kind ?? 'event'}${label}] ---\n${text}`)
	}
	if (seqs.length === 0) return { text: '', seqs: [] }
	return { text: truncateForWindow(blocks.join('\n'), maxTokens), seqs }
}
