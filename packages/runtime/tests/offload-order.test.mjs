/**
 * Offload-before-prune ordering, offload idempotency and per-step cap tests.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isOffloadText, OFFLOAD_TAG, resolveSettings } from '@core-attention/core'
import { AttentionOrchestrator, MAX_OFFLOADS_PER_SCAN } from '../dist/index.js'

function makeLog(events) {
	const bySeq = new Map()
	for (const event of events) {
		if (event) bySeq.set(event.seq, event)
	}
	return {
		id: 'offload-order',
		get length() {
			return bySeq.size
		},
		eventAt(seq) {
			return bySeq.get(seq) ?? null
		},
	}
}

function makePressureSettings(overrides = {}) {
	return resolveSettings(
		{
			window: { coreMemory: 0, heavy: 0, mid: 0, light: 0, work: 200000 },
			triggerRatio: 1,
			growthFloorTokens: 1000000,
			minStepsBetweenTransitions: 0,
			maxTransitionsPerCall: 0,
			maxTransitionsPerTurn: 0,
			minShrinkRatio: 0,
			minViableShadowTokens: 1000000,
			mergeFloorTokens: 1000000,
			localFold: false,
			guards: { retainTailTokens: 0 },
			recall: { enabled: false },
			offload: { enabled: true },
			...overrides,
		},
		{},
	)
}

function makeHost({ sessionId, events, surface, order }) {
	const commits = []
	const state = { events: events ?? [], surface: surface ?? [] }
	const host = {
		sessionId,
		origin: 'main',
		cwd: '/workspace/app',
		get log() {
			return makeLog(state.events)
		},
		commits,
		classifySurface() {
			return state.surface.map((node) => ({ ...node }))
		},
		injectRecallBlock() {},
		async commitSpan(request) {
			commits.push(request)
			order?.push(`commit:${request.kind}`)
			if (request.kind === 'offload') {
				const idx = state.surface.findIndex((node) => node.seq === request.seq)
				if (idx >= 0) {
					state.surface.splice(idx, 1, {
						seq: request.seq,
						tokens: 10,
						kind: 'work',
						tier: null,
						type: 'offload',
					})
				}
			}
			return { shadowedTokenCount: request.shadowedTokens ?? 0 }
		},
		pruneToolResults() {
			order?.push('prune')
			for (const node of state.surface) {
				if (node.kind === 'work' && node.type === 'tool/result' && node.tokens > 2200) {
					node.tokens = 2200
					const event = state.events[node.seq]
					if (event) event.text = '[host-pruned output]'
				}
			}
		},
		warn() {},
	}
	return { host, state }
}

describe('@core-attention/runtime offload-before-prune ordering', () => {
	it('offloads oversized tool results before the host backup pruner runs', async () => {
		const orch = new AttentionOrchestrator({ settings: makePressureSettings() })
		const original = 'L'.repeat(18000)
		const order = []
		const { host, state } = makeHost({
			sessionId: 'offload-first',
			order,
			events: [
				{ seq: 1, kind: 'user/message', text: 'hello' },
				{ seq: 2, kind: 'tool/result', name: 'bash', text: original, isError: false },
			],
			surface: [
				{ seq: 1, tokens: 100, kind: 'work', tier: null, type: 'user/message' },
				{ seq: 2, tokens: 6000, kind: 'work', tier: null, type: 'tool/result' },
			],
		})

		await orch.handlePressure(host)

		const offloadCommit = host.commits.find((c) => c.kind === 'offload')
		assert.ok(offloadCommit, 'an offload commit must be issued')
		assert.equal(host.commits[0].kind, 'offload', 'offload is the first commit')
		assert.ok(order.includes('commit:offload'))
		assert.ok(order.includes('prune'))
		assert.ok(order.indexOf('commit:offload') < order.indexOf('prune'), 'offload runs before prune')
		assert.equal(isOffloadText(offloadCommit.previewText), true)
		assert.ok(offloadCommit.previewText.length < 2200, 'preview is not the host-pruned 2200-token blob')
		assert.ok(offloadCommit.previewText.includes('L'.repeat(600)), 'preview keeps the 600-char head')
		assert.deepEqual(
			state.surface.find((n) => n.seq === 2).type,
			'offload',
			'prune saw an already-offloaded node',
		)
		assert.equal(
			state.events.find((event) => event.seq === 2).text,
			original,
			'prune never rewrote the original 6000-token output',
		)
	})

	it('skips tool results whose text already carries the offload marker (idempotency)', async () => {
		const orch = new AttentionOrchestrator({ settings: makePressureSettings() })
		const order = []
		const { host } = makeHost({
			sessionId: 'offload-idempotent',
			order,
			events: [
				{
					seq: 1,
					kind: 'tool/result',
					name: 'bash',
					text: `${OFFLOAD_TAG}\ntool: bash, original ~6000 tokens, seq 1\n${'x'.repeat(4000)}`,
					isError: false,
				},
			],
			surface: [{ seq: 1, tokens: 6000, kind: 'work', tier: null, type: 'tool/result' }],
		})

		await orch.handlePressure(host)

		assert.equal(host.commits.filter((c) => c.kind === 'offload').length, 0)
	})

	it('caps a single pressure scan at MAX_OFFLOADS_PER_SCAN (8) tool results', async () => {
		assert.equal(MAX_OFFLOADS_PER_SCAN, 8)
		const orch = new AttentionOrchestrator({ settings: makePressureSettings() })
		const events = []
		const surface = []
		for (let seq = 1; seq <= 10; seq += 1) {
			events[seq] = { seq, kind: 'tool/result', name: 'bash', text: `${seq}:${'q'.repeat(20000)}`, isError: false }
			surface.push({ seq, tokens: 6000, kind: 'work', tier: null, type: 'tool/result' })
		}
		const { host } = makeHost({ sessionId: 'offload-cap', events, surface })
		await orch.handlePressure(host)
		const offloads = host.commits.filter((c) => c.kind === 'offload')
		assert.equal(offloads.length, 8)

		const orch8 = new AttentionOrchestrator({ settings: makePressureSettings() })
		const events8 = []
		const surface8 = []
		for (let seq = 1; seq <= 8; seq += 1) {
			events8[seq] = { seq, kind: 'tool/result', name: 'bash', text: `${seq}:${'q'.repeat(20000)}`, isError: false }
			surface8.push({ seq, tokens: 6000, kind: 'work', tier: null, type: 'tool/result' })
		}
		const { host: host8 } = makeHost({ sessionId: 'offload-cap-8', events: events8, surface: surface8 })
		await orch8.handlePressure(host8)
		assert.equal(host8.commits.filter((c) => c.kind === 'offload').length, 8)
	})

	it('does not re-trigger Channel-1 recall injection on routine ingress offloads within the same user turn', async () => {
		const settings = resolveSettings(
			{
				preset: 'ultra',
				offload: { enabled: true, thresholdTokens: 4096, errorThresholdTokens: 3072 },
				recall: { enabled: true, topK: 8, injectTopK: 2, maxBlockTokens: 512 },
				ledger: { enabled: false },
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings })
		let recallInjections = 0
		const events = [
			{ seq: 0, kind: 'assistant/message', text: 'Archived alpha-signal diagnostic context for recall.' },
			{ seq: 1, kind: 'user/message', text: 'inspect alpha-signal across shards' },
		]
		const surface = [{ seq: 1, tokens: 100, kind: 'work', tier: null, type: 'user/message' }]
		const host = {
			sessionId: 'offload-no-recall-loop',
			log: {
				id: 'offload-no-recall-loop',
				get length() {
					return events.length
				},
				eventAt: (seq) => events[seq] ?? null,
			},
			classifySurface: () => surface.map((n) => ({ ...n })),
			isBalancedBefore: () => true,
			isBalancedAfter: () => true,
			injectRecallBlock: () => {
				recallInjections += 1
			},
			commitSpan: async (request) => {
				if (request.kind === 'offload') {
					const idx = surface.findIndex((n) => n.seq === request.seq)
					if (idx >= 0) surface[idx] = { ...surface[idx], tokens: 300, type: 'offload' }
					return { shadowedTokenCount: request.shadowedTokens }
				}
				return { shadowedTokenCount: 0 }
			},
		}

		for (let i = 0; i < 5; i += 1) {
			const seq = events.length
			events.push({
				seq,
				kind: 'tool/result',
				name: 'bash',
				text: `shard-${i} alpha-signal ${'z'.repeat(20000)}`,
				isError: false,
			})
			surface.push({ seq, tokens: 6000, kind: 'work', tier: null, type: 'tool/result' })
			await orch.handlePressure(host)
		}

		assert.equal(orch.windowFor('offload-no-recall-loop').stats.offloads, 5)
		assert.equal(recallInjections, 1, 'Channel-1 recall fires once per user turn, not once per offload')
	})
})
