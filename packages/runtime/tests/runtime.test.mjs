import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
	AttentionOrchestrator,
	CORE_MEMORY_TOOL,
	CoreMemoryStore,
	JsonlStore,
	Ledger,
	LogIndex,
	excerpt,
	protocolText,
	readHistory,
	renderHits,
} from '../dist/index.js'

function makeLog(id, events) {
	return {
		id,
		get length() {
			return events.length
		},
		eventAt(seq) {
			return events[seq] ?? null
		},
	}
}

describe('@core-attention/runtime', () => {
	it('indexes canonical events with BM25 + salience and supports custom retrievers', () => {
		const events = [
			{ seq: 0, kind: 'user/message', text: 'Always use UTC timestamps and threshold 850ms' },
			{ seq: 1, kind: 'tool/call', name: 'bash', arguments: '{"cmd":"cat metrics.json"}' },
			{ seq: 2, kind: 'tool/result', name: 'bash', text: 'node_07 latency 850ms error E-2041' },
			{ seq: 3, kind: 'tool/result', name: 'bash', text: '== TOOL OUTPUT OFFLOADED ==\ntool: bash, seq 2\n850ms E-2041' },
			{ seq: 4, kind: 'tool/result', name: 'read_history', text: 'echo copy of 850ms E-2041' },
		]
		const log = makeLog('s1', events)
		const idx = new LogIndex()
		const hits = idx.search(log, '850ms E-2041', 5)
		assert.ok(hits.length >= 1)
		assert.equal(hits[0].doc.seq, 2)
		assert.equal(hits.some((h) => h.doc.seq === 3 || h.doc.seq === 4), false, 'offload previews and read_history echo must not pollute BM25')
		assert.ok(renderHits('850ms', hits).includes('seq 2'))

		const verbatim = readHistory(log, { seq: 1, count: 2 })
		assert.deepEqual(verbatim.seqs, [1, 2])
		assert.ok(verbatim.text.includes('metrics.json'))

		// Custom array-returning retriever (embedding-ready SPI)
		const custom = new LogIndex({
			retrieverFactory: () => {
				const docs = new Map()
				return {
					add(id, text) {
						docs.set(id, text)
					},
					search() {
						return [{ id: '0', score: 0.99 }]
					},
				}
			},
		})
		const customHits = custom.search(log, 'anything', 3)
		assert.equal(customHits[0].doc.seq, 0)
	})

	it('derives CoreMemoryStore incrementally from tool/call events', () => {
		const events = [
			{ seq: 0, kind: 'user/message', text: 'hi' },
			{
				seq: 1,
				kind: 'tool/call',
				name: CORE_MEMORY_TOOL,
				arguments: JSON.stringify({ content: 'Constraint: stdlib-only' }),
			},
		]
		const log = makeLog('s2', events)
		const store = new CoreMemoryStore({ maxTokens: 512 })
		assert.equal(store.get(log), 'Constraint: stdlib-only')
		assert.ok(protocolText(store.get(log)).includes('Constraint: stdlib-only'))
	})

	it('rotates JsonlStore and writes decision audit records via Ledger', () => {
		const dir = mkdtempSync(join(tmpdir(), 'core-attention-rt-'))
		try {
			const file = join(dir, 'ledger.jsonl')
			const store = new JsonlStore({ path: file, maxBytes: 120, rotateKeep: 2 })
			for (let i = 0; i < 6; i += 1) store.append({ i, pad: 'x'.repeat(40) })
			const active = readFileSync(file, 'utf8')
			assert.ok(active.length > 0)

			const ledger = new Ledger({ path: join(dir, 'audit.jsonl') })
			ledger.decision({ action: 'decline', reason: 'no-growth', sessionId: 's1' })
			assert.equal(ledger.records[0].kind, 'decision')
			assert.equal(ledger.records[0].reason, 'no-growth')
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('orchestrates local fold and tool execution cleanly', () => {
		const orchestrator = new AttentionOrchestrator({ config: { window: { work: 1000 } } })
		const log = makeLog('s3', [{ seq: 0, kind: 'user/message', text: 'needle alpha-991' }])
		const res = orchestrator.searchHistory(log, 'alpha-991')
		assert.equal(res.hits, 1)
		assert.ok(res.text.includes('alpha-991'))

		const updated = orchestrator.updateCoreMemory(log, 'never mutate log')
		assert.equal(updated.updated, true)
		assert.ok(orchestrator.renderProtocol(log).includes('never mutate log'))
	})

	it('harvests incremental provider usage with cacheHitRate and builds merge fact anchors', () => {
		const orchestrator = new AttentionOrchestrator({ config: { window: { work: 1000 } } })
		const events = [
			{ seq: 0, kind: 'user/message', text: 'Constraint: threshold 850ms on node_07' },
			{
				seq: 1,
				kind: 'assistant/message',
				text: 'checked',
				usage: { inputTokens: 604, outputTokens: 281, totalTokens: 11381, cacheReadTokens: 10496 },
			},
			{
				seq: 2,
				kind: 'compaction/summary',
				text: '== OLDER HISTORY — medium summary ==\nsummary',
				usage: { inputTokens: 252, outputTokens: 1026, totalTokens: 13310, cacheReadTokens: 12032 },
			},
		]
		const log = makeLog('s4', events)
		assert.equal(orchestrator.syncUsage(log), 2)
		assert.equal(orchestrator.syncUsage(log), 0) // incremental idempotency

		const usageRecords = orchestrator.ledger.records.filter((r) => r.kind === 'usage')
		assert.equal(usageRecords.length, 2)
		assert.equal(usageRecords[0].cacheReadTokens, 10496)
		assert.ok(usageRecords[0].cacheHitRate > 0.94)

		const anchors = orchestrator.buildMergeFactAnchors(log, 0, 2)
		assert.ok(anchors.includes('850ms'))
		assert.equal(anchors.includes('== OLDER HISTORY'), false)
	})
})

describe('@core-attention/runtime async retrievers', () => {
	it('LogIndex.searchAsync supports an async Retriever returning Promise<RetrieverMatch[]>', async () => {
		const events = [
			{ seq: 0, kind: 'user/message', text: 'alpha-991 threshold' },
			{ seq: 1, kind: 'assistant/message', text: 'beta-772 whatever' },
		]
		const log = makeLog('async-1', events)
		const added = []
		let disposed = 0
		const idx = new LogIndex({
			retrieverFactory: () => ({
				async add(id, text) {
					await Promise.resolve()
					added.push([id, text])
				},
				async search(query, topK) {
					await Promise.resolve()
					// Async retriever: only return docs matching "alpha"
					if (!query.includes('alpha')) return []
					return [{ id: '0', score: 0.9 }, { id: '99', score: 0.5 }].slice(0, topK ?? 8)
				},
				dispose() {
					disposed += 1
				},
			}),
		})

		const hits = await idx.searchAsync(log, 'alpha', 3)
		assert.deepEqual(added.map(([id]) => id), ['0', '1'], 'both indexable events are awaited in order')
		assert.equal(hits.length, 1, 'unknown ids are dropped')
		assert.equal(hits[0].doc.seq, 0)

		// Salience ranking matches the sync path: importance 1 for user/message
		const syncLike = new LogIndex()
		const syncHits = syncLike.search(log, 'alpha', 3)
		assert.equal(syncHits.length, 1)
		assert.ok(hits[0].score > 0, 'score is positive and salience-adjusted')

		idx.forget('async-1')
		assert.equal(disposed, 1, 'forget calls retriever.dispose()')
	})

	it('LogIndex.forget tolerates a throwing dispose()', () => {
		const log = makeLog('async-2', [{ seq: 0, kind: 'user/message', text: 'hello' }])
		const idx = new LogIndex({
			retrieverFactory: () => ({
				add() {},
				search() {
					return []
				},
				dispose() {
					throw new Error('dispose boom')
				},
			}),
		})
		idx.ensure(log)
		assert.equal(idx.sessions.has('async-2'), true)
		assert.doesNotThrow(() => idx.forget('async-2'))
		assert.equal(idx.sessions.has('async-2'), false)
	})

	it('AttentionOrchestrator.handlePressure awaits async Channel-1 recall and fails open on rejection', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: { recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {
					await Promise.resolve()
				},
				async search() {
					await Promise.resolve()
					return [{ id: '0', score: 2.5 }]
				},
			}),
		})

		const log = makeLog('async-3', [{ seq: 0, kind: 'user/message', text: 'remember threshold 850ms' }])
		const injected = []
		const warnings = []
		const host = {
			sessionId: 'async-3',
			origin: 'subagent',
			cwd: '/workspace/app',
			log,
			classifySurface: () => [{ seq: 0, tokens: 100, kind: 'work', tier: null, type: 'user/message' }],
			isBalancedBefore: () => true,
			isBalancedAfter: () => true,
			injectRecallBlock: (text) => injected.push(text),
			commitSpan: async () => ({}),
			warn: (message) => warnings.push(message),
		}

		await orchestrator.handlePressure(host)
		assert.equal(injected.length, 1, 'async recall block is injected after await')
		assert.ok(injected[0].includes('850ms'))
		assert.deepEqual(warnings, [])

		// Async retriever that rejects must fail open: turn still completes.
		const failing = new AttentionOrchestrator({
			config: { recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {
					throw new Error('embedding backend offline')
				},
				async search() {
					throw new Error('embedding backend offline')
				},
			}),
		})
		const failingWarnings = []
		const failingInjected = []
		const failingHost = {
			...host,
			sessionId: 'async-4',
			injectRecallBlock: (text) => failingInjected.push(text),
			warn: (message, error) => failingWarnings.push(`${message}: ${error?.message ?? ''}`),
		}
		const result = await failing.handlePressure(failingHost)
		assert.equal(result, null)
		assert.equal(failingInjected.length, 0)
		assert.ok(failingWarnings.some((w) => w.includes('recall injection failed')))
	})

	it('searchHistoryAsync works over an async retriever and sync searchHistory stays intact', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: { window: { work: 1000 } },
			retrieverFactory: () => ({
				async add() {
					await Promise.resolve()
				},
				async search(query) {
					await Promise.resolve()
					return query.includes('needle') ? [{ id: '0', score: 1.5 }] : []
				},
			}),
		})
		const log = makeLog('async-5', [{ seq: 0, kind: 'user/message', text: 'needle alpha-991' }])
		const res = await orchestrator.searchHistoryAsync(log, 'needle')
		assert.equal(res.hits, 1)
		assert.ok(res.text.includes('alpha-991'))

		await assert.rejects(() => orchestrator.searchHistoryAsync(log, '   '), /non-empty query/)
	})

	it('skips redundant per-step Channel-1 recall until a new user message or compaction occurs', async () => {
		let searchCalls = 0
		const orchestrator = new AttentionOrchestrator({
			config: { recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {},
				async search() {
					searchCalls += 1
					return [{ id: '0', score: 1.0 }]
				},
			}),
		})

		const events = [{ seq: 0, kind: 'user/message', text: 'initial request' }]
		const log = makeLog('gate-1', events)
		const host = {
			sessionId: 'gate-1',
			origin: 'subagent',
			cwd: '/workspace/app',
			log,
			classifySurface: () => [{ seq: 0, tokens: 100, kind: 'work', tier: null, type: 'user/message' }],
			isBalancedBefore: () => true,
			isBalancedAfter: () => true,
			injectRecallBlock: () => {},
			commitSpan: async () => ({}),
		}

		// Step 1: runs once for initial user message
		await orchestrator.handlePressure(host)
		assert.equal(searchCalls, 1)

		// Steps 2 & 3: intermediate tool results arrive with no new user message and no compaction -> skipped
		events.push({ seq: 1, kind: 'tool/result', name: 'bash', text: 'huge shard 1' })
		await orchestrator.handlePressure(host)
		events.push({ seq: 2, kind: 'tool/result', name: 'bash', text: 'huge shard 2' })
		await orchestrator.handlePressure(host)
		assert.equal(searchCalls, 1, 'must not re-run Channel-1 recall synchronously on unchanged turn')

		// New user message arrives -> re-triggers once
		events.push({ seq: 3, kind: 'user/message', text: 'follow-up question' })
		await orchestrator.handlePressure(host)
		assert.equal(searchCalls, 2)
	})

	it('surfaces salient outlier prose in excerpt() on cross-lingual semantic hits with zero literal overlap', () => {
		const noiseLines = Array.from(
			{ length: 40 },
			(_, i) => `{"ts":"2026-12-02T00:${String(i).padStart(2, '0')}:00Z","shard":"shard_001","seq":${i},"latency_ms":42.1}`,
		)
		const postmortem =
			'Postmortem note: the Tokyo database replication backlog occurred when WAL hit 99%; operators failed over to standby-ap-09.'
		const bigShard = [
			'=== TELEMETRY SHARD shard_001 / 024 ===',
			...noiseLines.slice(0, 20),
			postmortem,
			...noiseLines.slice(20),
		].join('\n')

		// Chinese query has zero literal overlap with the English shard.
		const snippet = excerpt(bigShard, '东京机房数据库同步积压 备用节点')
		assert.ok(snippet.includes('shard_001'), 'keeps header context')
		assert.ok(snippet.includes('standby-ap-09'), 'surfaces buried postmortem outlier instead of head-only JSON')
	})
})
