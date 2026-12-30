import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { DshSessionLogPort, hasProtectedReasoningBlocks, messageText } from '../dist/dsh-log-port.js'

describe('@core-attention/dsh log translation', () => {
	it('maps DSH session events into CanonicalEvent via DshSessionLogPort', () => {
		const events = [
			{ type: 'user/message', data: { content: [{ type: 'text', text: 'check latency 850ms' }] } },
			{ type: 'tool/call', data: { name: 'update_core_memory', arguments: '{"content":"UTC only"}' } },
			{
				type: 'tool/result',
				data: {
					name: 'bash',
					isError: true,
					message: { content: [{ type: 'text', text: 'E-2041 failed' }], source: { callId: 'c1' } },
				},
			},
		]
		const fakeSession = {
			id: 'sess-1',
			seq: events.length,
			surface: { nodes: [0, 2] },
			eventAt(seq) {
				return events[seq] ?? null
			},
			deriveEventMessage(ev) {
				if (ev.type === 'user/message') return { content: ev.data.content }
				if (ev.type === 'tool/result') return ev.data.message
				return null
			},
			append() {},
		}

		const port = new DshSessionLogPort(fakeSession)
		assert.equal(port.id, 'sess-1')
		assert.equal(port.length, 3)

		assert.equal(port.eventAt(0)?.kind, 'user/message')
		assert.equal(port.eventAt(0)?.text, 'check latency 850ms')
		assert.equal(port.eventAt(1)?.kind, 'tool/call')
		assert.equal(port.eventAt(1)?.name, 'update_core_memory')
		assert.equal(port.eventAt(2)?.isError, true)
		assert.equal(port.eventAt(2)?.callId, 'c1')
		assert.equal(messageText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
	})

	it('resolves tool/result name via sourceEventSeqs when event.data.name is omitted (DSH 0.3.0 shape)', () => {
		const events = [
			{ type: 'tool/call', data: { name: 'read_history', arguments: '{"seq":27}' } },
			{
				type: 'tool/result',
				sourceEventSeqs: [0],
				data: {
					message: { content: [{ type: 'text', text: 'full verbatim log' }], source: { callId: 'c2' } },
				},
			},
		]
		const fakeSession = {
			id: 'sess-2',
			seq: events.length,
			surface: { nodes: [1] },
			eventAt(seq) {
				return events[seq] ?? null
			},
			deriveEventMessage(ev) {
				return ev.data?.message ?? null
			},
			append() {},
		}
		const port = new DshSessionLogPort(fakeSession)
		assert.equal(port.eventAt(1)?.name, 'read_history')
	})

	it('maps DSH pruned tool/result copies to tool/result/pruned so LogIndex skips double-indexing', () => {
		const events = [
			{ type: 'tool/call', data: { name: 'bash', arguments: '{"cmd":"inspect"}' } },
			{
				type: 'tool/result',
				sourceEventSeqs: [0],
				data: { message: { content: [{ type: 'text', text: 'full 18KB shard payload' }] } },
			},
			{ type: 'compaction/prune', data: { shadowedSeqs: [1] } },
			{
				type: 'tool/result',
				sourceEventSeqs: [1],
				data: { message: { content: [{ type: 'text', text: 'truncated 5KB pruned copy' }] } },
			},
		]
		const fakeSession = {
			id: 'sess-prune',
			seq: events.length,
			surface: { nodes: [3] },
			eventAt(seq) {
				return events[seq] ?? null
			},
			deriveEventMessage(ev) {
				return ev.data?.message ?? null
			},
			append() {},
		}
		const port = new DshSessionLogPort(fakeSession)
		assert.equal(port.eventAt(1)?.kind, 'tool/result')
		assert.equal(port.eventAt(1)?.name, 'bash')
		assert.equal(port.eventAt(3)?.kind, 'tool/result/pruned')
		assert.equal(port.eventAt(3)?.name, 'bash')
	})

	it('detects signed/encrypted reasoning blocks without false positives on plain reasoning', () => {
		assert.equal(hasProtectedReasoningBlocks({ content: [{ type: 'thinking', thinking: 'plain thought' }] }), false)
		assert.equal(
			hasProtectedReasoningBlocks({ content: [{ type: 'thinking', thinking: 'signed', signature: 'sig-abc' }] }),
			true,
		)
		assert.equal(hasProtectedReasoningBlocks({ content: [{ type: 'redacted_thinking', data: 'enc' }] }), true)
		assert.equal(
			hasProtectedReasoningBlocks({ content: [{ type: 'reasoning', encrypted_content: 'ciphertext' }] }),
			true,
		)
	})
})

// ---------------------------------------------------------------------------
// buildRetrieverFactory (harness-free, zero @deepseek-ai/* imports)
// ---------------------------------------------------------------------------

import { createServer } from 'node:http'
import { resolveSettings } from '@core-attention/core'
import { AttentionOrchestrator } from '@core-attention/runtime'
import { buildRetrieverFactory } from '../dist/dsh-retriever.js'

function makeCanonicalLog(id, events) {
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

describe('@core-attention/dsh buildRetrieverFactory', () => {
	it('returns pure BM25 when embedding is disabled', () => {
		const settings = resolveSettings({ recall: { embedding: { enabled: false } } }, {})
		const { retrieverFactory, mode } = buildRetrieverFactory(settings, {})
		assert.equal(retrieverFactory, undefined)
		assert.equal(mode, 'bm25')
	})

	it('warns and falls back to BM25 when enabled but baseURL or model is missing', () => {
		const warnings = []
		const missingUrl = resolveSettings(
			{ recall: { embedding: { enabled: true, baseURL: '  ', model: 'bge-m3' } } },
			{},
		)
		const r1 = buildRetrieverFactory(missingUrl, {}, (msg) => warnings.push(msg))
		assert.equal(r1.retrieverFactory, undefined)
		assert.equal(r1.mode, 'bm25')

		const missingModel = resolveSettings(
			{ recall: { embedding: { enabled: true, baseURL: 'http://127.0.0.1:11434/v1', model: '' } } },
			{},
		)
		const r2 = buildRetrieverFactory(missingModel, {}, (msg) => warnings.push(msg))
		assert.equal(r2.retrieverFactory, undefined)
		assert.equal(r2.mode, 'bm25')

		assert.equal(warnings.length, 2)
		for (const warning of warnings) {
			assert.match(warning, /baseURL or model is empty; falling back to BM25/)
		}
	})

	it('wires a hybrid(bge-m3) retriever against a local /v1/embeddings server end-to-end', async () => {
		const requests = []
		const server = createServer((req, res) => {
			let body = ''
			req.on('data', (chunk) => {
				body += chunk
			})
			req.on('end', () => {
				const payload = JSON.parse(body)
				requests.push({ url: req.url, auth: req.headers.authorization, payload })
				const inputs = Array.isArray(payload.input) ? payload.input : [payload.input]
				const data = inputs.map((text, index) => {
					// Two concepts: "timeout/latency" and "auth/login".
					const lowered = String(text).toLowerCase()
					const timeout = ['timeout', 'latency', 'slow', 'delay'].filter((w) => lowered.includes(w)).length
					const auth = ['auth', 'login', 'token', 'credential'].filter((w) => lowered.includes(w)).length
					return { index, embedding: [timeout + 0.01, auth + 0.01] }
				})
				res.writeHead(200, { 'content-type': 'application/json' })
				res.end(JSON.stringify({ data }))
			})
		})
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
		const { port } = server.address()
		try {
			const settings = resolveSettings(
				{
					window: { work: 1000 },
					recall: {
						enabled: true,
						embedding: {
							enabled: true,
							baseURL: `http://127.0.0.1:${port}/v1`,
							model: 'bge-m3',
						},
					},
				},
				{},
			)
			const warnings = []
			const { retrieverFactory, mode } = buildRetrieverFactory(settings, {}, (msg) => warnings.push(msg))
			assert.equal(mode, 'hybrid(bge-m3)')
			assert.equal(typeof retrieverFactory, 'function')

			const orchestrator = new AttentionOrchestrator({ settings, retrieverFactory })
			const log = makeCanonicalLog('sess-hybrid', [
				{ seq: 0, kind: 'user/message', text: 'always use UTC timestamps' },
				{ seq: 1, kind: 'tool/result', name: 'bash', text: 'database migration applied cleanly' },
				{ seq: 2, kind: 'tool/result', name: 'bash', text: 'slow request latency spike 850ms' },
			])

			// Semantic query with no lexical overlap with the "latency" doc.
			const res = await orchestrator.searchHistoryAsync(log, 'timeout delay', 3)
			assert.ok(res.hits >= 1, 'hybrid retrieval returns at least one hit')
			assert.ok(res.text.includes('850ms'), 'semantic match surfaces the latency doc')

			assert.ok(requests.length >= 2, 'docs and query were embedded')
			assert.ok(requests.every((r) => r.url === '/v1/embeddings'))
			assert.ok(requests.every((r) => r.auth === undefined), 'keyless local server gets no authorization header')
			assert.deepEqual(warnings, [], 'no fallback warnings on healthy server')
		} finally {
			await new Promise((resolve) => server.close(resolve))
		}
	})
})
