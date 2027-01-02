import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { AttentionOrchestrator } from '@core-attention/runtime'
import { MockHarnessHost } from '../dist/index.js'

describe('Core Attention harness conformance suite', () => {
	it('enforces idempotent convergence (second pressure call on unchanged surface declines no-growth)', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				window: { coreMemory: 100, heavy: 200, mid: 200, light: 0, work: 500 },
				guards: { retainTailTokens: 0 },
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
				guards: { retainTailTokens: 0 },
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
		// Archived (off-surface) evidence is recallable; the active user message itself is filtered out.
		subHost.events.push({
			seq: 0,
			kind: 'user/message',
			text: 'archived remember threshold 850ms on node_07 evidence',
		})
		subHost.appendWork('user/message', 'remember threshold 850ms on node_07', 100)
		await orchestrator.handlePressure(subHost)
		assert.equal(subHost.injectedRecalls.length, 1)
		assert.ok(subHost.injectedRecalls[0].includes('archived remember threshold 850ms'))
		// Same retrieval on next step must NOT rewrite recall block (prefix cache intact)
		await orchestrator.handlePressure(subHost)
		assert.equal(subHost.injectedRecalls.length, 1)
	})

	it('demotes recall-classified work blocks under the long preset (light:0) instead of leaving tier dead weight', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				preset: 'long',
				window: { light: 0 },
				guards: { retainTailTokens: 0 },
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				minViableShadowTokens: 100,
				mergeFloorTokens: 100000,
				maxTransitionsPerCall: 1,
				recall: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ sessionId: 'long-recall-block', origin: 'subagent' })
		host.surface.push(
			{ seq: 0, tokens: 16384, kind: 'system', tier: null, type: 'system/message', text: 'system' },
			{ seq: 1, tokens: 60000, kind: 'tier', tier: 'MID', type: 'user/message', text: 'summary' },
			{
				seq: 2,
				tokens: 56000,
				kind: 'work',
				tier: null,
				type: 'recall',
				text: '[RECALLED CONTEXT — auto-injected]\nold evidence',
			},
			{ seq: 3, tokens: 56000, kind: 'work', tier: null, type: 'user/message', text: 'current work' },
		)

		// light:0 means LIGHT is disabled, so the recall work block is demoted to MID.
		const result = await orchestrator.handlePressure(host)
		assert.ok(result, 'over-budget long window compacts instead of declining no-transition')
		assert.equal(host.commits.length, 1)
		assert.deepEqual(
			{
				kind: host.commits[0].kind,
				op: host.commits[0].op,
				start: host.commits[0].start,
				end: host.commits[0].end,
				tier: host.commits[0].tier,
			},
			{ kind: 'transition', op: 'demote', start: 2, end: 2, tier: 'MID' },
		)
		assert.equal(orchestrator.windowSnapshot(host).overBudget, false)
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
		host.events.push({ seq: 0, kind: 'user/message', text: 'archived async recall needle 850ms' })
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

	it('compacts a completed chapter as one labeled semantic unit while protecting the active chapter', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 200 },
				guards: { retainTailTokens: 0 },
				triggerRatio: 0.9,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				minViableShadowTokens: 50,
				mergeFloorTokens: 100000,
				localFold: false,
				recall: { enabled: false },
				offload: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ sessionId: 'semantic-e2e', origin: 'subagent' })
		host.appendWork('system/message', 'system prompt', 100)
		host.appendWork('user/message', 'task start', 40)
		host.appendWork('tool/call', '', 0, {
			name: 'update_task_plan',
			arguments: JSON.stringify({
				goal: 'ship feature',
				chapters: [
					{
						title: 'Ch1',
						subtasks: [
							{ title: 'S1', status: 'active' },
							{ title: 'S2', status: 'pending' },
						],
					},
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }] },
				],
			}),
		})
		host.appendWork('assistant/message', 'chapter one work a', 60)
		host.appendWork('assistant/message', 'chapter one work b', 60)
		host.appendWork('tool/call', '', 0, {
			name: 'update_task_plan',
			arguments: JSON.stringify({
				goal: 'ship feature',
				chapters: [
					{
						title: 'Ch1',
						subtasks: [
							{ title: 'S1', status: 'done', outcome: 'o1' },
							{ title: 'S2', status: 'done', outcome: 'o2' },
						],
					},
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }] },
				],
			}),
		})
		host.appendWork('assistant/message', 'active chapter two work', 100)

		const result = await orchestrator.handlePressure(host)
		assert.ok(result, 'token pressure triggers compaction')
		assert.equal(host.commits.length, 1)
		const commit = host.commits[0]
		assert.equal(commit.kind, 'transition')
		assert.equal(commit.start, 3)
		assert.equal(commit.end, 4)
		assert.deepEqual(commit.semantic, {
			kind: 'chapter',
			chapterIndex: 0,
			title: 'Ch1',
			outcome: 'o1 | o2',
		})
		assert.equal(
			host.commits.some((request) => request.kind === 'transition' && request.end >= 6),
			false,
			'active chapter work (seq 6) is not cut',
		)
		assert.ok(
			host.surface.some((node) => node.text.includes('[CHAPTER Ch1]')),
			'summary body carries the chapter label',
		)
		assert.ok(
			host.surface.some((node) => node.seq === 6 && node.text === 'active chapter two work'),
			'active chapter work remains verbatim on the surface',
		)
	})

	it('progressively demotes Work -> LIGHT -> MID -> HEAVY and bounds HEAVY self-merge steady state', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				window: { coreMemory: 0, heavy: 3000, mid: 2000, light: 1200, work: 2000 },
				guards: { retainTailTokens: 0 },
				triggerRatio: 0.75,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 40,
				minShrinkRatio: 0,
				minViableShadowTokens: 200,
				mergeFloorTokens: 300,
				allowHeavySelfMerge: true,
				localFold: false,
				recall: { enabled: false },
				offload: { enabled: false },
			},
		})
		const host = new MockHarnessHost({ sessionId: 'lod-progressive', origin: 'subagent' })
		host.summaryShrinkRatio = 0.9
		host.appendWork('system/message', 'sys', 100)
		for (let i = 0; i < 10; i += 1) host.appendWork('user/message', `w${i}`, 1000)

		for (let i = 0; i < 20; i += 1) {
			await orchestrator.handlePressure(host)
			orchestrator.onTurnIdle(host.sessionId)
		}

		const lods = host.commits.filter((c) => c.kind === 'transition')
		assert.ok(
			lods.some((c) => c.op === 'demote' && c.tier === 'LIGHT'),
			'Work workers demote into LIGHT first',
		)
		assert.ok(
			lods.some((c) => c.op === 'merge' && c.tier === 'MID'),
			'LIGHT summaries merge into MID',
		)

		// Add pressure so the MID summary progresses into HEAVY.
		for (let round = 0; round < 4; round += 1) {
			host.appendWork('user/message', `late work ${round}a`, 2500)
			host.appendWork('user/message', `late work ${round}b`, 2500)
			for (let i = 0; i < 8; i += 1) {
				await orchestrator.handlePressure(host)
				orchestrator.onTurnIdle(host.sessionId)
			}
		}
		const later = host.commits.filter((c) => c.kind === 'transition')
		assert.ok(
			later.some((c) => c.op === 'merge' && c.tier === 'HEAVY'),
			'MID summaries merge into HEAVY',
		)

		const beforeCount = host.commits.length
		for (let i = 0; i < 4; i += 1) {
			await orchestrator.handlePressure(host)
			orchestrator.onTurnIdle(host.sessionId)
		}
		assert.equal(host.commits.length, beforeCount, 'steady state after reaching HEAVY must not keep spinning transitions')
		assert.ok(host.surface.length <= 6, 'surface node count remains bounded after progressive merging')
	})

	it('auto-clamps ultra on 128K/64K models and leaves 1M untouched', () => {
		const orchestrator = new AttentionOrchestrator({
			config: { recall: { enabled: false }, offload: { enabled: false } },
		})
		assert.equal(orchestrator.settings.preset, 'ultra')

		const host128 = new MockHarnessHost({
			sessionId: 'clamp-128k',
			origin: 'subagent',
			modelWindow: { contextWindow: 128000, maxTokens: 16384 },
		})
		const snap128 = orchestrator.windowSnapshot(host128)
		assert.equal(snap128.effectivePreset, 'fusion')
		assert.equal(snap128.clampedFrom, 'ultra')
		assert.equal(snap128.cap, 90112)
		assert.equal(snap128.modelContextWindow, 128000)

		const host64 = new MockHarnessHost({
			sessionId: 'clamp-64k',
			origin: 'subagent',
			modelWindow: { contextWindow: 64000, maxTokens: 8192 },
		})
		const snap64 = orchestrator.windowSnapshot(host64)
		assert.equal(snap64.effectivePreset, 'tight')
		assert.equal(snap64.clampedFrom, 'ultra')
		assert.equal(snap64.cap, 45056)
		assert.equal(snap64.modelContextWindow, 64000)

		const host1m = new MockHarnessHost({
			sessionId: 'clamp-1m',
			origin: 'subagent',
			modelWindow: { contextWindow: 1000000, maxTokens: 32768 },
		})
		const snap1m = orchestrator.windowSnapshot(host1m)
		assert.equal(snap1m.effectivePreset, 'ultra')
		assert.equal(snap1m.clampedFrom, null)
		assert.equal(snap1m.cap, 245760)
		assert.equal(snap1m.modelContextWindow, 1000000)

		const throwingHost = new MockHarnessHost({ sessionId: 'clamp-throw', origin: 'subagent' })
		throwingHost.shouldRejectModelWindow = true
		const snapThrow = orchestrator.windowSnapshot(throwingHost)
		assert.equal(snapThrow.effectivePreset, 'ultra')
		assert.equal(snapThrow.clampedFrom, null)
		assert.equal(snapThrow.modelContextWindow, null)
	})

	it('P0 tryLocalFold enforces shadowed budget and shrink boundary without throwing', () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
				localFold: true,
				lightLogFraction: 0.5,
				lightLocalCapTokens: 8192,
				localShrinkRatio: 0.85,
				recall: { enabled: false },
				offload: { enabled: false },
			},
		})
		const logLines = Array.from({ length: 80 }, (_, i) => {
			if (i % 3 === 0) {
				return JSON.stringify({ ts: `2026-01-02T12:00:${String(i).padStart(2, '0')}Z`, level: 'info', step: i, status: 'ok', path: 'src/app.ts' })
			}
			return JSON.stringify({ ts: `2026-01-02T12:00:${String(i).padStart(2, '0')}Z`, message: 'plain prose detail', n: i })
		})
		const text = logLines.join('\n')
		const folded = orchestrator.tryLocalFold(text, 9408, 'MID', 'anchor', 'fold-boundary')
		assert.ok(folded, 'log-like span within budget boundary folds locally')
		assert.ok(folded.tokens <= Math.floor(9408 * 0.85), 'fold respects the hard token budget')
		assert.ok(folded.tokens <= 8192, 'fold respects lightLocalCapTokens even at larger shadowedTokens')
		assert.ok(folded.text.includes('== OLDER HISTORY'), 'folded text carries the tier tag')
		assert.equal(orchestrator.tryLocalFold('', 9408, 'MID'), null, 'empty text returns null')
		assert.equal(orchestrator.tryLocalFold('plain prose only without log structure', 100, 'MID'), null, 'non-log span falls back to LLM')
	})

	it('awaits async warm() background hook and remains fail-open when it throws or rejects', async () => {
		let warmCalls = 0
		const okOrch = new AttentionOrchestrator({
			config: { sessionScope: 'all', recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {},
				async search() {
					return []
				},
				async warm() {
					warmCalls += 1
					await Promise.resolve()
				},
			}),
		})
		const okHost = new MockHarnessHost({ sessionId: 'warm-ok', origin: 'subagent' })
		okHost.appendWork('user/message', 'warm architecture note', 100)
		await okOrch.handlePressure(okHost)
		okOrch.observeStep(okHost)
		assert.ok(warmCalls >= 1, 'warm() was invoked by observeStep')

		let rejectCalls = 0
		const rejectOrch = new AttentionOrchestrator({
			config: { sessionScope: 'all', recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {},
				async search() {
					return []
				},
				async warm() {
					rejectCalls += 1
					throw new Error('embedding warm unavailable')
				},
			}),
		})
		const rejectHost = new MockHarnessHost({ sessionId: 'warm-reject', origin: 'subagent' })
		rejectHost.appendWork('user/message', 'warm architecture note', 100)
		assert.doesNotThrow(() => rejectOrch.observeStep(rejectHost), 'rejecting async warm() must not throw')
		assert.ok(rejectCalls >= 1)
		assert.equal(rejectHost.injectedRecalls.length, 0)
		// Give the rejected promise a microtask turn; an unhandled rejection would fail node:test.
		await Promise.resolve()
		await Promise.resolve()

		const syncThrowOrch = new AttentionOrchestrator({
			config: { sessionScope: 'all', recall: { enabled: true, injectTopK: 2 } },
			retrieverFactory: () => ({
				async add() {},
				async search() {
					return []
				},
				warm() {
					throw new Error('sync warm failure')
				},
			}),
		})
		const throwHost = new MockHarnessHost({ sessionId: 'warm-sync', origin: 'subagent' })
		throwHost.appendWork('user/message', 'warm architecture note', 100)
		assert.doesNotThrow(() => syncThrowOrch.observeStep(throwHost), 'throwing warm() is caught fail-open')
	})
})

describe('Core Attention v0.5.0 incremental Task Plan invariants', () => {
	it('keeps [TASK PLAN FOCUS] O(1)-bounded across unbounded multi-chapter init → advance → add_chapter → revise → history', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const events = []
		const log = {
			id: 'plan-unbounded',
			get length() {
				return events.length
			},
			eventAt(seq) {
				return events[seq] ?? null
			},
		}
		const pushCall = (payload) => {
			const seq = events.length
			const callId = `call-${seq}`
			events.push({ seq, kind: 'tool/call', name: 'update_task_plan', callId, arguments: JSON.stringify(payload) })
			events.push({
				seq: events.length,
				kind: 'tool/result',
				name: 'update_task_plan',
				text: 'ok',
				callId,
			})
			return seq
		}

		// init with 10 chapters, then advance through 10 chapters → 20 subtask advances.
		const chapters = Array.from({ length: 10 }, (_, i) => ({
			title: `Chapter ${i + 1}`,
			subtasks: [`C${i + 1}-S1`, `C${i + 1}-S2`],
		}))
		pushCall({ op: 'init', goal: 'unbounded multi-chapter task plan', chapters })

		let lastFocus = ''
		for (let i = 0; i < 20; i += 1) {
			const res = orchestrator.updateTaskPlan({ op: 'advance', outcome: `done milestone ${i + 1}` }, log)
			assert.equal(res.ok, true, `advance ${i + 1} is valid`)
			assert.equal(res.focusBlock.length > 0, true)
			lastFocus = res.focusBlock
			assert.ok(
				res.tokens <= 384,
				`focus block stays <= 384 tokens after ${i + 1} advances (got ${res.tokens})`,
			)
			pushCall({ op: 'advance', outcome: `done milestone ${i + 1}` })
		}

		// After advancing through all 10 chapters (plan now fully done), archive line + O(1) view holds.
		assert.ok(lastFocus.includes('[TASK PLAN FOCUS]'))
		assert.ok(lastFocus.includes('Goal: unbounded multi-chapter task plan'))
		assert.ok(/Archived: Ch\.1-Ch\.\d+/.test(lastFocus), 'earlier chapters archive into a single counter line')
		assert.ok(lastFocus.includes('Recent: [done]'), 'recent 1-2 completed chapters render as one-line summaries')
		assert.ok(/\(seq \d+\.\.\d+\)/.test(lastFocus), 'recent completed chapters carry seq ranges')

		// add_chapter extends an open-ended task and keeps the focus block bounded.
		const addRes = orchestrator.updateTaskPlan(
			{ op: 'add_chapter', title: 'Chapter 11', subtasks: ['C11-S1'] },
			log,
		)
		assert.equal(addRes.ok, true)
		assert.ok(addRes.chapters === 11)
		assert.ok(addRes.tokens <= 384)
		pushCall({ op: 'add_chapter', title: 'Chapter 11', subtasks: ['C11-S1'] })

		// revise adjusts an upcoming chapter by 1-based index.
		const revRes = orchestrator.updateTaskPlan(
			{ op: 'revise', chapter: 11, title: 'Chapter 11 (revised)' },
			log,
		)
		assert.equal(revRes.ok, true)
		assert.ok(revRes.tokens <= 384)
		pushCall({ op: 'revise', chapter: 11, title: 'Chapter 11 (revised)' })

		// history returns the full one-line chapter directory on demand without mutating the plan.
		const histRes = orchestrator.updateTaskPlan({ op: 'history' }, log)
		assert.equal(histRes.ok, true)
		assert.equal(histRes.mutated, false)
		assert.ok(histRes.historyBlock.includes('[TASK PLAN HISTORY]'))
		assert.ok(histRes.historyBlock.includes('Ch.11'))
		assert.ok(histRes.historyBlock.includes('Chapter 11 (revised)'))
	})

	it('keeps renderProtocol(log) byte-for-byte identical across all plan mutations (0% System Prompt KV prefix invalidation)', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const events = []
		const log = {
			id: 'plan-protocol-stability',
			get length() {
				return events.length
			},
			eventAt(seq) {
				return events[seq] ?? null
			},
		}
		const pushCall = (payload) => {
			const seq = events.length
			const callId = `call-${seq}`
			events.push({ seq, kind: 'tool/call', name: 'update_task_plan', callId, arguments: JSON.stringify(payload) })
			events.push({
				seq: events.length,
				kind: 'tool/result',
				name: 'update_task_plan',
				text: 'ok',
				callId,
			})
		}

		const baseline = orchestrator.renderProtocol(log)

		pushCall({ op: 'init', goal: 'stable protocol test', chapters: [{ title: 'Ch1', subtasks: ['S1', 'S2'] }] })
		assert.equal(orchestrator.renderProtocol(log), baseline, 'init leaves system prompt identical')

		orchestrator.updateTaskPlan({ op: 'advance', outcome: 's1 done' }, log)
		assert.equal(orchestrator.renderProtocol(log), baseline, 'advance leaves system prompt identical')
		pushCall({ op: 'advance', outcome: 's1 done' })

		orchestrator.updateTaskPlan({ op: 'advance', outcome: 's2 done' }, log)
		assert.equal(orchestrator.renderProtocol(log), baseline, 'second advance leaves system prompt identical')
		pushCall({ op: 'advance', outcome: 's2 done' })

		orchestrator.updateTaskPlan({ op: 'add_chapter', title: 'Ch2', subtasks: ['S3'] }, log)
		assert.equal(orchestrator.renderProtocol(log), baseline, 'add_chapter leaves system prompt identical')
		pushCall({ op: 'add_chapter', title: 'Ch2', subtasks: ['S3'] })

		orchestrator.updateTaskPlan({ op: 'revise', chapter: 2, title: 'Ch2 (revised)' }, log)
		assert.equal(orchestrator.renderProtocol(log), baseline, 'revise leaves system prompt identical')
		pushCall({ op: 'revise', chapter: 2, title: 'Ch2 (revised)' })

		orchestrator.updateTaskPlan({ op: 'history' }, log)
		assert.equal(orchestrator.renderProtocol(log), baseline, 'history leaves system prompt identical')
		pushCall({ op: 'history' })
	})

	it('archives early chapter outcomes but keeps them indexed and recallable via search_history', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const events = []
		const log = {
			id: 'plan-recall',
			get length() {
				return events.length
			},
			eventAt(seq) {
				return events[seq] ?? null
			},
		}
		const pushCall = (payload) => {
			const seq = events.length
			const callId = `call-${seq}`
			events.push({ seq, kind: 'tool/call', name: 'update_task_plan', callId, arguments: JSON.stringify(payload) })
			events.push({
				seq: events.length,
				kind: 'tool/result',
				name: 'update_task_plan',
				text: 'ok',
				callId,
			})
		}
		const pushText = (text) => {
			const seq = events.length
			events.push({ seq, kind: 'assistant/message', text })
		}

		// Build a 10-chapter plan where every chapter has a distinctive outcome recorded in an early advance.
		const chapters = Array.from({ length: 10 }, (_, i) => ({
			title: `Chapter ${i + 1}`,
			subtasks: [`C${i + 1}-S1`],
		}))
		pushCall({ op: 'init', goal: 'recall archived outcomes', chapters })
		for (let i = 0; i < 10; i += 1) {
			pushText(`work on chapter ${i + 1}`)
			const outcome = `ARCHIVED-NEEDLE-${String(i + 1).padStart(2, '0')} outcome detail`
			orchestrator.updateTaskPlan({ op: 'advance', outcome }, log)
			pushCall({ op: 'advance', outcome })
			pushText(`finished chapter ${i + 1}`)
		}

		// The early chapter outcome (Chapter 1) is archived out of the focus block...
		const focusRes = orchestrator.updateTaskPlan({ op: 'history' }, log)
		assert.equal(focusRes.ok, true)
		const focusBlock = focusRes.focusBlock
		assert.ok(focusBlock.includes('[TASK PLAN FOCUS]'))
		assert.ok(focusBlock.includes('Archived:'), 'early chapters collapse into the archived counter line')

		// ...but remains indexed and recallable verbatim from the append-only session log.
		const recall = orchestrator.searchHistory(log, 'ARCHIVED-NEEDLE-01', 5)
		assert.ok(recall.hits >= 1, 'archived chapter outcome remains indexed for search_history')
		assert.ok(recall.text.includes('ARCHIVED-NEEDLE-01'), 'search_history returns the archived outcome text')
	})
})
