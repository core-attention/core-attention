import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { estimateTokens, tierOfText } from '@core-attention/core'
import { AttentionOrchestrator, PlanStore, protocolText } from '../dist/index.js'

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

function planCall(seq, plan) {
	return { seq, kind: 'tool/call', name: 'update_task_plan', arguments: JSON.stringify(plan) }
}

function planV(overrides = {}) {
	return {
		goal: 'ship feature',
		chapters: [
			{
				title: 'Ch1',
				subtasks: [
					{ title: 'S1', status: 'pending' },
					{ title: 'S2', status: 'pending' },
				],
			},
			{
				title: 'Ch2',
				subtasks: [
					{ title: 'S3', status: 'pending' },
					{ title: 'S4', status: 'pending' },
				],
			},
		],
		...overrides,
	}
}

function makePressureHost({ sessionId, events, surface, onCommit }) {
	const commits = []
	const state = { events: events ?? [], surface: surface ?? [] }
	return {
		sessionId,
		origin: 'subagent',
		cwd: '/workspace/app',
		get log() {
			return makeLog(sessionId, state.events)
		},
		commits,
		classifySurface() {
			return state.surface.map((node) => ({ ...node }))
		},
		isBalancedBefore: () => true,
		isBalancedAfter: () => true,
		injectRecallBlock() {},
		async commitSpan(request) {
			commits.push(request)
			if (onCommit) await onCommit(request, state)
			return { shadowedTokenCount: request.shadowedTokens ?? 0 }
		},
		warn() {},
	}
}

describe('@core-attention/runtime PlanStore', () => {
	it('reconstructs plans, completion boundaries, activeStartSeq, and ignores malformed updates', () => {
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			planCall(1, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }, { title: 'S2', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 2, kind: 'user/message', text: 'work s1' },
			planCall(3, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 4, kind: 'user/message', text: 'work s2' },
			planCall(5, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'done', outcome: 'o2' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 6, kind: 'user/message', text: 'work s3' },
			planCall(7, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'done', outcome: 'o2' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'done', outcome: 'o3' }, { title: 'S4', status: 'active' }] },
				],
			})),
		]
		const log = makeLog('plan-store-1', events)
		const store = new PlanStore()
		assert.equal(store.get(makeLog('plan-store-empty', [])), null)

		// Stage 1: plan created, S1 active from seq 1.
		let state = store.get(makeLog('plan-store-1', events.slice(0, 1)))
		assert.equal(state, null)
		state = store.get(makeLog('plan-store-1', events.slice(0, 2)))
		assert.ok(state)
		assert.deepEqual(state.boundaries, [])
		assert.equal(state.activeStartSeq, 1)

		// Stage 2 (incremental): S1 done at seq 3 -> endpoint 2.
		state = store.get(makeLog('plan-store-1', events.slice(0, 4)))
		assert.deepEqual(state.boundaries, [
			{
				kind: 'subtask',
				chapterIndex: 0,
				subtaskIndex: 0,
				title: 'S1',
				outcome: 'o1',
				startSeq: 1,
				endSeq: 2,
			},
		])
		assert.equal(state.activeStartSeq, 3)

		// Stage 3: chapter 1 completes -> only a chapter boundary (no subtask boundaries).
		state = store.get(makeLog('plan-store-1', events.slice(0, 6)))
		assert.equal(state.boundaries.length, 1)
		assert.deepEqual(state.boundaries[0], {
			kind: 'chapter',
			chapterIndex: 0,
			title: 'Ch1',
			outcome: 'o1 | o2',
			startSeq: 1,
			endSeq: 4,
		})
		assert.equal(state.activeStartSeq, 5)

		// Stage 4: ch2 S3 done (chapter not fully done) -> chapter boundary + subtask boundary.
		state = store.get(log)
		assert.equal(state.boundaries.length, 2)
		assert.equal(state.boundaries[0].kind, 'chapter')
		assert.deepEqual(state.boundaries[1], {
			kind: 'subtask',
			chapterIndex: 1,
			subtaskIndex: 0,
			title: 'S3',
			outcome: 'o3',
			startSeq: 5,
			endSeq: 6,
		})
		assert.equal(state.activeStartSeq, 7)

		// Malformed JSON and invalid plan payloads are ignored fail-open.
		const before = store.updates
		events.push({ seq: 8, kind: 'tool/call', name: 'update_task_plan', arguments: '{not json' })
		events.push(
			planCall(9, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }] },
				],
			})),
		)
		state = store.get(log)
		assert.equal(store.updates, before)
		assert.equal(state.plan.goal, 'ship feature')
		assert.equal(state.boundaries.length, 2)

		// Re-sending the same plan does not reset boundary timing.
		events.push(planCall(10, planV({
			chapters: [
				{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'done', outcome: 'o2' }] },
				{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'done', outcome: 'o3' }, { title: 'S4', status: 'active' }] },
			],
		})))
		const duplicate = store.get(log)
		assert.deepEqual(duplicate.boundaries, state.boundaries)
		assert.equal(duplicate.activeStartSeq, 7)
	})

	it('uses the latest plan state on revert and supports forget()', () => {
		const events = [
			planCall(0, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }, { title: 'S2', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 1, kind: 'user/message', text: 'work' },
			planCall(2, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 3, kind: 'user/message', text: 'work' },
			planCall(4, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'done', outcome: 'o2' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
			{ seq: 5, kind: 'user/message', text: 'work' },
			planCall(6, planV({
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'o1' }, { title: 'S2', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }, { title: 'S4', status: 'pending' }] },
				],
			})),
		]
		const log = makeLog('plan-store-revert', events)
		const store = new PlanStore()
		const state = store.get(log)
		assert.equal(state.boundaries.some((boundary) => boundary.kind === 'chapter'), false, 'reverted chapter is not complete')
		assert.deepEqual(state.boundaries, [
			{
				kind: 'subtask',
				chapterIndex: 0,
				subtaskIndex: 0,
				title: 'S1',
				outcome: 'o1',
				startSeq: 0,
				endSeq: 1,
			},
		])
		assert.equal(state.activeStartSeq, 6)
		store.forget('plan-store-revert')
		assert.equal(store.sessions.has('plan-store-revert'), false)
		const rebuilt = store.get(log)
		assert.equal(rebuilt.plan.goal, 'ship feature')
		assert.equal(rebuilt.boundaries.length, 1)
	})
})

describe('@core-attention/runtime protocol plan block', () => {
	it('adds plan instructions unconditionally and a bounded [TASK PLAN] block when a plan exists', () => {
		const noPlan = protocolText('core')
		assert.ok(noPlan.includes('update_task_plan'))
		assert.ok(noPlan.includes('chapter milestones'))
		assert.ok(noPlan.includes('update_core_memory'))
		assert.ok(noPlan.includes('sparingly'))
		assert.equal(noPlan.includes('[TASK PLAN]'), false)

		const plan = {
			goal: 'Refactor store',
			chapters: [
				{
					title: 'Investigate',
					subtasks: [{ title: 'Read code', status: 'done', outcome: 'mapped flow' }],
				},
			],
		}
		const withPlan = protocolText('core', plan)
		assert.ok(withPlan.includes('[TASK PLAN]'))
		assert.ok(withPlan.includes('Goal: Refactor store'))
		assert.ok(withPlan.includes('- Read code [done] - mapped flow'))
		assert.ok(withPlan.includes('core memory'))
		const lines = withPlan.split('\n')
		const start = lines.findIndex((line) => line === '[TASK PLAN]')
		assert.ok(start > 0)

		const orchestrator = new AttentionOrchestrator({ config: {} })
		const log = makeLog('protocol-1', [
			planCall(0, {
				goal: 'Refactor store',
				chapters: [{ title: 'Investigate', subtasks: [{ title: 'Read code', status: 'done' }] }],
			}),
		])
		assert.ok(orchestrator.renderProtocol(log).includes('[TASK PLAN]'))
		assert.equal(orchestrator.renderProtocol(makeLog('protocol-empty', [])).includes('[TASK PLAN]'), false)
	})

	it('local fold carries the semantic label after the tier tag', () => {
		const orchestrator = new AttentionOrchestrator({
			config: { localFold: true, lightLogFraction: 0.5, localShrinkRatio: 0.9, lightLocalCapTokens: 8192 },
		})
		const logs = Array.from({ length: 20 }, (_, i) => `{"ts":"2026-01-01T00:00:${String(i).padStart(2, '0')}Z","level":"info","msg":"heartbeat ok","ms":${10 + i}}`).join('\n')
		const folded = orchestrator.tryLocalFold(logs, 4000, 'MID', '[SECTION S1]')
		assert.ok(folded)
		assert.equal(tierOfText(folded.text), 'MID')
		assert.ok(folded.text.includes('[SECTION S1]'))
		assert.ok(folded.text.indexOf('[SECTION S1]') > 0)
		assert.ok(folded.text.includes('== OLDER HISTORY'))

		const plain = orchestrator.tryLocalFold(logs, 4000, 'MID')
		assert.ok(plain)
		assert.equal(plain.text.includes('[SECTION S1]'), false)
	})
})

describe('@core-attention/runtime handlePressure semantic boundaries', () => {
	const baseSettings = {
		window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 200 },
		triggerRatio: 0.9,
		growthFloorTokens: 0,
		minStepsBetweenTransitions: 0,
		maxTransitionsPerCall: 1,
		maxTransitionsPerTurn: 5,
		minShrinkRatio: 0,
		minViableShadowTokens: 30,
		mergeFloorTokens: 100000,
		localFold: false,
		guards: { retainTailTokens: 0 },
		recall: { enabled: false },
		offload: { enabled: false },
	}

	it('prefers a completed section over legacy slicing and carries semantic metadata', async () => {
		const orchestrator = new AttentionOrchestrator({ config: baseSettings })
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			planCall(1, {
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }, { title: 'S2', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }] },
				],
			}),
			{ seq: 2, kind: 'user/message', text: 's1 work' },
			{ seq: 3, kind: 'assistant/message', text: 's1 work' },
			{ seq: 4, kind: 'assistant/message', text: 's1 work' },
			planCall(5, {
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'done', outcome: 'S1 done' }, { title: 'S2', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }] },
				],
			}),
			{ seq: 6, kind: 'assistant/message', text: 'active work' },
		]
		const surface = [
			{ seq: 2, tokens: 60, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 3, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 4, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 6, tokens: 100, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const host = makePressureHost({ sessionId: 'semantic-section', events, surface })
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 1)
		const commit = host.commits[0]
		assert.equal(commit.kind, 'transition')
		assert.equal(commit.op, 'demote')
		assert.equal(commit.tier, 'MID')
		assert.equal(commit.start, 2)
		assert.equal(commit.end, 4, 'compresses the whole completed section, not just legacy excess')
		assert.equal(commit.shadowedTokens, 180)
		assert.deepEqual(commit.semantic, {
			kind: 'section',
			chapterIndex: 0,
			subtaskIndex: 0,
			title: 'S1',
			outcome: 'S1 done',
		})
		assert.equal(commit.end < 6, true, 'active section node is protected')
		const decision = orchestrator.ledger.records.filter((record) => record.kind === 'decision').at(-1)
		assert.equal(decision?.action, 'commit')
		assert.equal(decision?.reason, 'semantic-demote')
		assert.deepEqual(decision?.semantic, commit.semantic)
	})

	it('compresses a fully completed chapter as one unit and protects the active chapter', async () => {
		const settings = { ...baseSettings, triggerRatio: 0.7 }
		const orchestrator = new AttentionOrchestrator({ config: settings })
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			planCall(1, {
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }, { title: 'S2', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'pending' }] },
				],
			}),
			{ seq: 2, kind: 'assistant/message', text: 'chapter work' },
			{ seq: 3, kind: 'assistant/message', text: 'chapter work' },
			planCall(4, {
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
			{ seq: 5, kind: 'assistant/message', text: 'active chapter work' },
		]
		const surface = [
			{ seq: 2, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 3, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 5, tokens: 100, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const host = makePressureHost({ sessionId: 'semantic-chapter', events, surface })
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 1)
		const commit = host.commits[0]
		assert.equal(commit.kind, 'transition')
		assert.equal(commit.start, 2)
		assert.equal(commit.end, 3)
		assert.equal(commit.shadowedTokens, 120)
		assert.deepEqual(commit.semantic, {
			kind: 'chapter',
			chapterIndex: 0,
			title: 'Ch1',
			outcome: 'o1 | o2',
		})
	})

	it('protects the active section from non-urgent legacy candidates', async () => {
		const settings = {
			...baseSettings,
			window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
			triggerRatio: 0.85,
		}
		const orchestrator = new AttentionOrchestrator({ config: settings })
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			planCall(1, {
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'pending' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S2', status: 'pending' }] },
				],
			}),
			{ seq: 2, kind: 'user/message', text: 'early work' },
			{ seq: 3, kind: 'assistant/message', text: 'early work' },
			planCall(4, {
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S2', status: 'pending' }] },
				],
			}),
			{ seq: 5, kind: 'assistant/message', text: 'active work' },
		]
		const surface = [
			{ seq: 2, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 3, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 5, tokens: 100, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const host = makePressureHost({ sessionId: 'protect-active', events, surface })
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 0, 'non-urgent pressure does not cut the active section')
		const decision = orchestrator.ledger.records.filter((record) => record.kind === 'decision').at(-1)
		assert.equal(decision?.action, 'decline')
		assert.equal(decision?.reason, 'no-transition')
		assert.match(String(decision?.detail), /active=4/)

		// Over budget releases the active-section protection and falls back to legacy slicing.
		const overOrch = new AttentionOrchestrator({ config: settings })
		const overEvents = events.slice(0, 5).concat([{ seq: 5, kind: 'assistant/message', text: 'active work' }])
		const overSurface = [
			{ seq: 2, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 3, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 5, tokens: 300, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const overHost = makePressureHost({
			sessionId: 'protect-active-over',
			events: overEvents,
			surface: overSurface,
		})
		await overOrch.handlePressure(overHost)
		assert.equal(overHost.commits.length, 1)
		assert.equal(overHost.commits[0].kind, 'transition')
		assert.equal(overHost.commits[0].semantic, undefined)
	})

	it('fails open to legacy slicing when PlanStore throws and matches no-plan behavior', async () => {
		const settings = { ...baseSettings, window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 } }
		const orchestrator = new AttentionOrchestrator({ config: settings })
		orchestrator.planStore.get = () => {
			throw new Error('plan store boom')
		}
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			{ seq: 1, kind: 'user/message', text: 'work' },
			{ seq: 2, kind: 'user/message', text: 'work' },
		]
		const surface = [
			{ seq: 0, tokens: 70, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 1, tokens: 70, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 2, tokens: 70, kind: 'work', tier: null, type: 'user/message' },
		]
		const host = makePressureHost({ sessionId: 'fail-open-plan', events, surface })
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 1)
		assert.equal(host.commits[0].kind, 'transition')
		assert.equal('semantic' in host.commits[0], false)

		// No plan at all: identical legacy transition without semantic metadata.
		const plain = new AttentionOrchestrator({ config: settings })
		const plainHost = makePressureHost({ sessionId: 'no-plan', events, surface })
		await plain.handlePressure(plainHost)
		assert.equal(plainHost.commits.length, 1)
		assert.deepEqual(
			{
				kind: plainHost.commits[0].kind,
				op: plainHost.commits[0].op,
				start: plainHost.commits[0].start,
				end: plainHost.commits[0].end,
				tier: plainHost.commits[0].tier,
			},
			{
				kind: host.commits[0].kind,
				op: host.commits[0].op,
				start: host.commits[0].start,
				end: host.commits[0].end,
				tier: host.commits[0].tier,
			},
		)
		assert.equal('semantic' in plainHost.commits[0], false)
	})

	it('updateTaskPlan validates input without throwing and reports plan size', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const log = makeLog('update-plan', [])
		const ok = orchestrator.updateTaskPlan(log, {
			goal: 'goal',
			chapters: [{ title: 'Ch', subtasks: [{ title: 'S', status: 'active' }] }],
		})
		assert.equal(ok.updated, true)
		assert.equal(ok.chapters, 1)
		assert.equal(ok.subtasks, 1)
		assert.ok(ok.tokens > 0)
		assert.ok(ok.tokens <= 512)

		const bad = orchestrator.updateTaskPlan(log, { goal: '', chapters: [] })
		assert.equal(bad.updated, false)
		assert.equal(bad.tokens, 0)
		assert.equal(bad.chapters, 0)
		assert.equal(bad.subtasks, 0)
		assert.equal(typeof bad.error, 'string')
		assert.ok(bad.error.length > 0)
	})
})
