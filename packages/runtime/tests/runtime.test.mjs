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
