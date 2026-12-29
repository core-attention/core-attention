import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { AttentionOrchestrator } from '@core-attention/runtime'
import { MockHarnessHost } from '../dist/index.js'

describe('Core Attention harness conformance suite', () => {
	it('enforces idempotent convergence (second pressure call on unchanged surface declines no-growth)', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				window: { coreMemory: 100, heavy: 200, mid: 200, light: 0, work: 500 },
				growthFloorTokens: 200,
				minStepsBetweenTransitions: 1,
				minViableShadowTokens: 100,
				mergeFloorTokens: 200,
				recall: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ origin: 'subagent' })
		host.appendWork('system/message', 'sys', 100)
		host.appendWork('user/message', 'task 1', 450)
		host.appendWork('assistant/message', 'resp 1', 450)
		host.appendWork('user/message', 'task 2', 450)
		host.appendWork('assistant/message', 'resp 2', 450)
		host.summaryShrinkRatio = 0.6
		// Cap is 1000; maxTransitionsPerCall = 1 so one demotion leaves window still > 1000
		orchestrator.settings.plan.maxTransitionsPerCall = 1

		const first = await orchestrator.handlePressure(host)
		assert.ok(first, 'first over-budget call should commit a demotion')
		assert.equal(host.commits.length, 1)
		assert.equal(host.commits[0].kind, 'transition')

		// Unchanged surface (even while still over cap) must be a strict no-op (no-growth)
		const second = await orchestrator.handlePressure(host)
		assert.equal(second, null)
		assert.equal(host.commits.length, 1)
		const lastDecision = orchestrator.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(lastDecision?.action, 'decline')
		assert.equal(lastDecision?.reason, 'no-growth')
	})

	it('fails closed on commit error and prevents retry spin via fruitless gate', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				window: { coreMemory: 100, heavy: 200, mid: 200, light: 0, work: 500 },
				growthFloorTokens: 200,
				minStepsBetweenTransitions: 1,
				minViableShadowTokens: 100,
				recall: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ origin: 'subagent' })
		host.appendWork('system/message', 'sys', 100)
		host.appendWork('user/message', 'big 1', 700)
		host.appendWork('user/message', 'big 2', 500)
		host.failNextCommit = new Error('shrink guard rejected')

		const first = await orchestrator.handlePressure(host)
		assert.equal(first, null)

		// Next call on identical surface declines no-growth (anchored at failed size)
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 1)

		// Once genuine growth arrives, fruitless is observed & cleared once before retrying
		host.appendWork('user/message', 'new content', 300)
		await orchestrator.handlePressure(host)
		const decisions = orchestrator.ledger.records.filter((r) => r.kind === 'decision')
		assert.equal(decisions.at(-1)?.reason, 'fruitless')
	})

	it('offloads oversized tool results at ingress without mutating in observeOnly mode', async () => {
		const observeOrch = new AttentionOrchestrator({
			config: {
				observeOnly: true,
				offload: { enabled: true, thresholdTokens: 500 },
				recall: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ origin: 'subagent' })
		host.appendWork('tool/result', 'X'.repeat(5000), 1200, { name: 'bash' })

		await observeOrch.handlePressure(host)
		assert.equal(host.commits.length, 0)
		assert.ok(
			observeOrch.ledger.records.some((r) => r.kind === 'decision' && r.action === 'observe' && r.reason === 'would-offload-size'),
		)

		const liveOrch = new AttentionOrchestrator({
			config: {
				observeOnly: false,
				offload: { enabled: true, thresholdTokens: 500 },
				recall: { enabled: false },
			},
		})
		await liveOrch.handlePressure(host)
		assert.equal(host.commits.length, 1)
		assert.equal(host.commits[0].kind, 'offload')
		// Original verbatim result remains in the append-only log for read_history
		const recovered = liveOrch.readHistory(host.log, { seq: 0, count: 1 })
		assert.ok(recovered.text.includes('XXXX'))

		// Recall tool outputs (read_history / search_history) are NEVER offloaded
		host.appendWork('tool/result', 'Y'.repeat(5000), 1500, { name: 'read_history' })
		host.appendWork('tool/result', 'Z'.repeat(5000), 1500, { name: 'search_history' })
		await liveOrch.handlePressure(host)
		assert.equal(host.commits.length, 1, 'read_history and search_history results must be exempt from offload')
	})

	it('gates Channel-1 recall writes by retrieval signature and honors sessionScope/disabledWorkspaces', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				sessionScope: 'subagent',
				disabledWorkspaces: ['/tmp/off'],
				recall: { enabled: true, injectTopK: 2 },
			},
		})

		const mainHost = new MockHarnessHost({ sessionId: 'main-1', origin: 'main' })
		mainHost.appendWork('user/message', 'needle alpha-42', 100)
		await orchestrator.handlePressure(mainHost)
		assert.equal(mainHost.injectedRecalls.length, 0)

		const offHost = new MockHarnessHost({ sessionId: 'off-1', origin: 'subagent', cwd: '/tmp/off/project' })
		offHost.appendWork('user/message', 'needle alpha-42', 100)
		await orchestrator.handlePressure(offHost)
		assert.equal(offHost.injectedRecalls.length, 0)

		const subHost = new MockHarnessHost({ sessionId: 'sub-1', origin: 'subagent', cwd: '/workspace/ok' })
		subHost.appendWork('user/message', 'remember threshold 850ms on node_07', 100)
		await orchestrator.handlePressure(subHost)
		assert.equal(subHost.injectedRecalls.length, 1)
		// Same retrieval on next step must NOT rewrite recall block (prefix cache intact)
		await orchestrator.handlePressure(subHost)
		assert.equal(subHost.injectedRecalls.length, 1)
	})

	it('awaits async retrievers for Channel-1 recall and fails open when the retriever rejects', async () => {
		const asyncOrch = new AttentionOrchestrator({
			config: { sessionScope: 'all', recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {
					await Promise.resolve()
				},
				async search() {
					await Promise.resolve()
					return [{ id: '0', score: 1.25 }]
				},
			}),
		})
		const host = new MockHarnessHost({ sessionId: 'async-ok', origin: 'subagent' })
		host.appendWork('user/message', 'async recall needle 850ms', 100)
		await asyncOrch.handlePressure(host)
		assert.equal(host.injectedRecalls.length, 1, 'async Channel-1 recall is awaited and injected')
		assert.ok(host.injectedRecalls[0].includes('850ms'))
		assert.deepEqual(host.warnings, [])

		const failingOrch = new AttentionOrchestrator({
			config: { sessionScope: 'all', recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {
					throw new Error('retriever unavailable')
				},
				async search() {
					throw new Error('retriever unavailable')
				},
			}),
		})
		const failingHost = new MockHarnessHost({ sessionId: 'async-fail', origin: 'subagent' })
		failingHost.appendWork('user/message', 'async recall needle 850ms', 100)
		const result = await failingOrch.handlePressure(failingHost)
		assert.equal(result, null, 'recall failure must not abort the turn')
		assert.equal(failingHost.injectedRecalls.length, 0)
		assert.ok(failingHost.warnings.some((w) => w.includes('recall injection failed')))
	})
})
