import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { estimateTokens, tierOfText } from '@core-attention/core'
import {
	AttentionOrchestrator,
	PlanStore,
	parsePlanArguments,
	parsePlanOpArguments,
	protocolText,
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
	it('renders plan guidance unconditionally and NEVER injects the mutable [TASK PLAN] into the system prompt', () => {
		const noPlan = protocolText('core')
		assert.ok(noPlan.includes('update_task_plan'))
		assert.ok(noPlan.includes('op="init"'))
		assert.ok(noPlan.includes('op="advance"'))
		assert.ok(noPlan.includes('op="add_chapter"'))
		assert.ok(noPlan.includes('op="revise"'))
		assert.ok(noPlan.includes('op="history"'))
		assert.ok(noPlan.includes('[TASK PLAN FOCUS]'))
		assert.ok(noPlan.includes('Compaction aligns to completed chapter/subtask boundaries'))
		assert.ok(noPlan.includes('update_core_memory'))
		assert.ok(noPlan.includes('sparingly'))
		assert.equal(noPlan.includes('[TASK PLAN]'), false)

		// Backward-compatible signature: the 2nd argument is accepted but ignored.
		const plan = {
			goal: 'Refactor store',
			chapters: [
				{
					title: 'Investigate',
					subtasks: [{ title: 'Read code', status: 'done', outcome: 'mapped flow' }],
				},
			],
		}
		const withPlanArg = protocolText('core', plan)
		assert.equal(withPlanArg, noPlan, 'passing a plan must not change the system prompt')
		assert.equal(withPlanArg.includes('[TASK PLAN]'), false)
		assert.equal(withPlanArg.includes('Refactor store'), false)
		assert.ok(withPlanArg.includes('core memory'))

		// Zero-KV-invalidation invariant: the rendered system prompt is byte-for-byte
		// identical before and after init / advance / add_chapter calls.
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const events = [{ seq: 0, kind: 'user/message', text: 'start' }]
		const log = makeLog('protocol-1', events)
		const baseline = orchestrator.renderProtocol(log)

		events.push({
			seq: 1,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify({
				op: 'init',
				goal: 'Refactor store',
				chapters: [
					{ title: 'Investigate', subtasks: ['Read code', 'Map flow'] },
					{ title: 'Implement', subtasks: ['Patch store'] },
				],
			}),
		})
		assert.equal(orchestrator.renderProtocol(log), baseline, 'init must not change the system prompt')
		assert.equal(orchestrator.renderProtocol(log).includes('[TASK PLAN]'), false)

		events.push({
			seq: 2,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify({ op: 'advance', outcome: 'mapped flow' }),
		})
		assert.equal(orchestrator.renderProtocol(log), baseline, 'advance must not change the system prompt')

		events.push({
			seq: 3,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify({ op: 'add_chapter', title: 'Verify', subtasks: ['Run tests'] }),
		})
		assert.equal(orchestrator.renderProtocol(log), baseline, 'add_chapter must not change the system prompt')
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

	it('updateTaskPlan evaluates an op and returns the compact LOD focus block', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const log = makeLog('update-plan', [])
		const ok = orchestrator.updateTaskPlan(
			{
				goal: 'goal',
				chapters: [{ title: 'Ch', subtasks: [{ title: 'S', status: 'active' }] }],
			},
			log,
		)
		assert.equal(ok.ok, true)
		assert.equal(ok.op, 'replace')
		assert.equal(ok.mutated, true)
		assert.equal(ok.chapters, 1)
		assert.equal(ok.subtasks, 1)
		assert.ok(ok.tokens > 0)
		assert.ok(ok.tokens <= 384)
		assert.ok(ok.focusBlock.includes('[TASK PLAN FOCUS]'))
		assert.ok(ok.focusBlock.includes('Goal: goal'))
		assert.equal(Array.isArray(ok.boundaries), true)
		assert.deepEqual(ok.plan.chapters[0].subtasks[0], { title: 'S', status: 'active' })

		const bad = orchestrator.updateTaskPlan({ goal: '', chapters: [] }, log)
		assert.equal(bad.ok, false)
		assert.equal(bad.mutated, false)
		assert.equal(bad.tokens, 0)
		assert.equal(bad.chapters, 0)
		assert.equal(bad.subtasks, 0)
		assert.equal(bad.focusBlock, '')
		assert.equal(typeof bad.error, 'string')
		assert.ok(bad.error.length > 0)
	})

	it('updateTaskPlan replace without goal succeeds after init and fails cleanly without an active plan', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const events = [
			{
				seq: 0,
				kind: 'tool/call',
				name: 'update_task_plan',
				callId: 'call-init',
				arguments: JSON.stringify({
					op: 'init',
					goal: 'ship v0.5.2',
					chapters: [{ title: 'Ch1', subtasks: ['S1', 'S2'] }],
				}),
			},
			{ seq: 1, kind: 'tool/result', name: 'update_task_plan', callId: 'call-init', text: 'ok' },
		]
		const log = makeLog('replace-goal-inherit', events)

		// First replace: no active plan yet in a fresh evaluateOperation context before init? Use an empty log.
		const emptyLog = makeLog('replace-no-plan', [])
		const noPlan = orchestrator.updateTaskPlan(
			{
				op: 'replace',
				chapters: [{ title: 'Ch', subtasks: [{ title: 'S', status: 'active' }] }],
			},
			emptyLog,
		)
		assert.equal(noPlan.ok, false)
		assert.equal(noPlan.mutated, false)
		assert.match(noPlan.error, /goal must be a non-empty string/)

		// With the init recorded in the log, replace omitting goal inherits it.
		const before = orchestrator.planStore.get(log)
		assert.equal(before.plan.goal, 'ship v0.5.2')
		const inherited = orchestrator.updateTaskPlan(
			{
				op: 'replace',
				chapters: [{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }] }],
			},
			log,
		)
		assert.equal(inherited.ok, true)
		assert.equal(inherited.op, 'replace')
		assert.equal(inherited.mutated, true)
		assert.equal(inherited.plan.goal, 'ship v0.5.2', 'replace inherits the active plan goal')
		assert.ok(inherited.focusBlock.includes('Goal: ship v0.5.2'))
		assert.equal(inherited.plan.chapters[0].title, 'Ch2')

		// A replace WITH a new goal updates it.
		const updated = orchestrator.updateTaskPlan(
			{
				op: 'replace',
				goal: 'new goal',
				chapters: [{ title: 'Ch3', subtasks: [{ title: 'S4', status: 'active' }] }],
			},
			log,
		)
		assert.equal(updated.ok, true)
		assert.equal(updated.plan.goal, 'new goal')
		assert.ok(updated.focusBlock.includes('Goal: new goal'))
	})
})

describe('@core-attention/runtime incremental PlanStore replay', () => {
	it('parses incremental ops and keeps legacy parsePlanArguments for full-plan calls', () => {
		assert.deepEqual(
			parsePlanOpArguments(JSON.stringify({ op: 'advance', outcome: 'done 1' })),
			{ op: 'advance', outcome: 'done 1' },
		)
		assert.deepEqual(
			parsePlanOpArguments({ op: 'add_chapter', title: 'New', subtasks: ['task'] }),
			{ op: 'add_chapter', title: 'New', subtasks: [{ title: 'task', status: 'pending' }] },
		)
		assert.equal(parsePlanOpArguments('{not json'), null)
		assert.equal(parsePlanOpArguments(''), null)
		assert.equal(parsePlanOpArguments({ op: 'unknown' }), null)
		assert.equal(parsePlanArguments('{not json'), null)
		assert.equal(parsePlanArguments(JSON.stringify({ op: 'history' })), null)

		// Legacy full-plan call (no op) still parses through both helpers.
		const legacy = { goal: 'legacy goal', chapters: [{ title: 'C', subtasks: [{ title: 'S', status: 'active' }] }] }
		const legacyParsed = parsePlanArguments(JSON.stringify(legacy))
		assert.equal(legacyParsed.goal, 'legacy goal')
		assert.equal(parsePlanOpArguments(JSON.stringify(legacy)).op, 'replace')

		// init can also be parsed as a full plan by the legacy helper.
		const initParsed = parsePlanArguments(
			JSON.stringify({ op: 'init', goal: 'g', chapters: [{ title: 'C', subtasks: ['S'] }] }),
		)
		assert.equal(initParsed.goal, 'g')
		assert.deepEqual(initParsed.chapters[0].subtasks, [{ title: 'S', status: 'active' }])
	})

	it('replays init → advance → advance → add_chapter → revise → history with accurate boundaries across 10+ chapters', () => {
		const opCall = (seq, payload) => ({
			seq,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify(payload),
		})
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			opCall(1, {
				op: 'init',
				goal: 'ship v0.5.0',
				chapters: [
					{ title: 'Ch1', subtasks: ['S1', 'S2'] },
					{ title: 'Ch2', subtasks: ['S3', 'S4'] },
				],
			}),
			{ seq: 2, kind: 'assistant/message', text: 'work s1' },
			opCall(3, { op: 'advance', outcome: 'o1' }),
			{ seq: 4, kind: 'assistant/message', text: 'work s2' },
			opCall(5, { op: 'advance', outcome: 'o2' }),
			{ seq: 6, kind: 'assistant/message', text: 'work s3' },
			opCall(7, { op: 'advance', outcome: 'o3' }),
			{ seq: 8, kind: 'assistant/message', text: 'work s4' },
			opCall(9, { op: 'advance', outcome: 'o4' }),
			{ seq: 10, kind: 'assistant/message', text: 'work s5' },
			opCall(11, { op: 'add_chapter', title: 'Ch3', subtasks: ['S5', 'S6'] }),
			{ seq: 12, kind: 'assistant/message', text: 'work s5' },
			opCall(13, { op: 'advance', outcome: 'o5' }),
			{ seq: 14, kind: 'assistant/message', text: 'work s6' },
			opCall(15, { op: 'advance', outcome: 'o6' }),
			{ seq: 16, kind: 'assistant/message', text: 'work next' },
			opCall(17, { op: 'history' }),
		]
		// Push 9 more chapters via add_chapter to exceed 10 chapters total.
		let seq = events.length
		for (let i = 4; i <= 12; i += 1) {
			events.push({ seq, kind: 'assistant/message', text: `work ch${i}` })
			events.push(opCall(seq + 1, { op: 'add_chapter', title: `Ch${i}`, subtasks: [`T${i}`, `U${i}`] }))
			seq += 2
		}
		const reviseSeq = seq
		events.push(opCall(reviseSeq, { op: 'revise', chapter: 12, title: 'Ch12 (revised)' }))

		const log = makeLog('plan-incremental', events)
		const store = new PlanStore()
		const state = store.get(log)
		assert.ok(state)
		assert.equal(state.plan.goal, 'ship v0.5.0')
		assert.equal(state.plan.chapters.length, 12, '10+ chapters accumulated incrementally')
		// Mutating calls: 1 init + 6 advances + 10 add_chapter + 1 revise = 18.
		// The history call is non-mutating and must NOT increment updates.
		assert.equal(store.updates, 18, 'history does not increment updates; all mutating ops do')
		assert.equal(state.plan.chapters[11].title, 'Ch12 (revised)')

		// Chapter boundaries for fully completed chapters.
		const chapterBoundaries = state.boundaries.filter((b) => b.kind === 'chapter')
		assert.deepEqual(
			chapterBoundaries.map((b) => ({
				chapterIndex: b.chapterIndex,
				title: b.title,
				outcome: b.outcome,
				startSeq: b.startSeq,
				endSeq: b.endSeq,
			})),
			[
				{ chapterIndex: 0, title: 'Ch1', outcome: 'o1 | o2', startSeq: 1, endSeq: 4 },
				{ chapterIndex: 1, title: 'Ch2', outcome: 'o3 | o4', startSeq: 5, endSeq: 8 },
				{ chapterIndex: 2, title: 'Ch3', outcome: 'o5 | o6', startSeq: 11, endSeq: 14 },
			],
		)

		// No subtask is done outside a completed chapter yet: Ch4's first subtask (T4)
		// was activated by the add_chapter at seq 19 and is still the active focus.
		const subtaskBoundaries = state.boundaries.filter((b) => b.kind === 'subtask')
		assert.deepEqual(subtaskBoundaries, [])

		// Active focus: Ch4 subtask T4, started at the add_chapter for Ch5 (seq 19).
		assert.equal(state.plan.chapters[3].subtasks[0].title, 'T4')
		assert.equal(state.plan.chapters[3].subtasks[0].status, 'active')
		assert.equal(state.plan.chapters[3].subtasks[1].status, 'pending')
		assert.equal(state.activeStartSeq, 19)

		// history at seq 17 did not mutate or reset boundary timing.
		const afterRevision = store.get(log)
		assert.equal(afterRevision.activeStartSeq, state.activeStartSeq)
		assert.deepEqual(afterRevision.boundaries, state.boundaries)
	})

	it('neutralizes live tool execution double-application (with and without excludeCallId)', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const opCall = (seq, payload, callId) => ({
			seq,
			kind: 'tool/call',
			name: 'update_task_plan',
			callId,
			arguments: JSON.stringify(payload),
		})
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			opCall(1, { op: 'init', goal: 'ship', chapters: [{ title: 'Ch1', subtasks: ['S1', 'S2', 'S3'] }] }, 'call-init'),
			{ seq: 2, kind: 'tool/result', name: 'update_task_plan', callId: 'call-init', text: 'ok' },
			{ seq: 3, kind: 'assistant/message', text: 'working s1' },
			// DSH appends the assistant/message (with its tool/call) BEFORE tool.execute() runs:
			// there is NO tool/result after this in-flight call yet.
			{
				seq: 4,
				kind: 'tool/call',
				name: 'update_task_plan',
				callId: 'call-advance-1',
				arguments: JSON.stringify({ op: 'advance', outcome: 'done 1' }),
			},
		]
		const log = makeLog('live-advance', events)

		// Include the in-flight tool/call as the live tool would.
		const args = { op: 'advance', outcome: 'done 1' }
		const withoutExclude = orchestrator.updateTaskPlan(args, log)
		assert.equal(withoutExclude.ok, true)
		assert.equal(withoutExclude.op, 'advance')
		assert.equal(withoutExclude.mutated, true)
		assert.equal(withoutExclude.plan.chapters[0].subtasks[0].status, 'done', 'advances exactly once')
		assert.equal(withoutExclude.plan.chapters[0].subtasks[1].status, 'active')
		assert.equal(withoutExclude.plan.chapters[0].subtasks[2].status, 'pending')
		assert.ok(withoutExclude.focusBlock.includes('[TASK PLAN FOCUS]'))
		assert.ok(withoutExclude.focusBlock.includes('Goal: ship'))
		assert.ok(withoutExclude.focusBlock.includes('S1'))
		assert.equal(withoutExclude.plan.chapters[0].subtasks[0].outcome, 'done 1')

		// Explicit excludeCallId yields the identical single advance.
		const withExclude = orchestrator.updateTaskPlan(args, log, { excludeCallId: 'call-advance-1' })
		assert.deepEqual(withExclude.plan, withoutExclude.plan, 'excludeCallId prevents double-application')
		assert.equal(withExclude.plan.chapters[0].subtasks[2].status, 'pending')
		assert.deepEqual(withExclude.boundaries, withoutExclude.boundaries)

		// The live log itself replays to the same single-advance state once read back.
		const state = orchestrator.planStore.get(log)
		assert.equal(state.plan.chapters[0].subtasks[0].status, 'done')
		assert.equal(state.plan.chapters[0].subtasks[1].status, 'active')
		assert.equal(state.plan.chapters[0].subtasks[2].status, 'pending')
		assert.equal(state.boundaries.length, 1)
		assert.deepEqual(state.boundaries[0], {
			kind: 'subtask',
			chapterIndex: 0,
			subtaskIndex: 0,
			title: 'S1',
			outcome: 'done 1',
			startSeq: 1,
			endSeq: 3,
		})
	})

	it('op: "history" returns [TASK PLAN HISTORY] without mutating plan state or boundaries', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const opCall = (seq, payload) => ({
			seq,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify(payload),
		})
		const events = [
			opCall(0, { op: 'init', goal: 'deliver', chapters: [{ title: 'Ch1', subtasks: ['S1', 'S2'] }] }),
			{ seq: 1, kind: 'assistant/message', text: 'work' },
			opCall(2, { op: 'advance', outcome: 'done s1' }),
			{ seq: 3, kind: 'assistant/message', text: 'work' },
			opCall(4, { op: 'advance', outcome: 'done s2' }),
			{ seq: 5, kind: 'assistant/message', text: 'next work' },
		]
		const log = makeLog('history-op', events)
		const before = orchestrator.planStore.get(log)
		const updatesBefore = orchestrator.planStore.updates
		assert.equal(before.plan.chapters[0].subtasks.every((s) => s.status === 'done'), true)

		// Evaluate history against a log that also includes the in-flight history call.
		events.push(opCall(6, { op: 'history' }))
		const res = orchestrator.updateTaskPlan({ op: 'history' }, log)
		assert.equal(res.ok, true)
		assert.equal(res.op, 'history')
		assert.equal(res.mutated, false)
		assert.ok(res.historyBlock.includes('[TASK PLAN HISTORY]'))
		assert.ok(res.historyBlock.includes('Ch.1'))
		assert.ok(res.historyBlock.includes('(seq 0..2)') || res.historyBlock.includes('(seq 0..3)'))
		assert.equal(res.historyBlock.includes('done s1'), true)

		const afterState = orchestrator.planStore.get(log)
		assert.equal(orchestrator.planStore.updates, updatesBefore, 'history does not increment updates')
		assert.deepEqual(afterState.boundaries, before.boundaries, 'history leaves boundaries intact')
		assert.equal(afterState.activeStartSeq, before.activeStartSeq, 'history leaves activeStartSeq intact')
	})

	it('semantic compaction aligns to completed chapter boundaries from incremental init + advance calls', async () => {
		const orchestrator = new AttentionOrchestrator({
			config: {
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
			},
		})
		const opCall = (seq, payload) => ({
			seq,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify(payload),
		})
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start' },
			opCall(1, {
				op: 'init',
				goal: 'refactor',
				chapters: [
					{ title: 'Ch1', subtasks: ['S1', 'S2'] },
					{ title: 'Ch2', subtasks: ['S3'] },
				],
			}),
			{ seq: 2, kind: 'assistant/message', text: 's1 work' },
			{ seq: 3, kind: 'assistant/message', text: 's2 work' },
			opCall(4, { op: 'advance', outcome: 'o1' }),
			{ seq: 5, kind: 'assistant/message', text: 's2 more work' },
			opCall(6, { op: 'advance', outcome: 'o2' }),
			{ seq: 7, kind: 'assistant/message', text: 'active chapter work' },
		]
		const surface = [
			{ seq: 2, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 3, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 5, tokens: 60, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 7, tokens: 100, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const host = makePressureHost({ sessionId: 'incremental-compaction', events, surface })
		await orchestrator.handlePressure(host)
		assert.equal(host.commits.length, 1)
		const commit = host.commits[0]
		assert.equal(commit.kind, 'transition')
		assert.equal(commit.start, 2)
		assert.equal(commit.end, 5, 'whole completed chapter [2..5] is compressed as one unit')
		assert.equal(commit.shadowedTokens, 180)
		assert.deepEqual(commit.semantic, {
			kind: 'chapter',
			chapterIndex: 0,
			title: 'Ch1',
			outcome: 'o1 | o2',
		})
	})

	it('indexes archived chapter outcomes from op="advance" and recalls them via searchHistory', () => {
		const orchestrator = new AttentionOrchestrator({ config: { window: { work: 1000 } } })
		const opCall = (seq, payload) => ({
			seq,
			kind: 'tool/call',
			name: 'update_task_plan',
			arguments: JSON.stringify(payload),
		})
		const events = [
			{ seq: 0, kind: 'user/message', text: 'start migration' },
			opCall(1, {
				op: 'init',
				goal: 'migrate schema',
				chapters: [{ title: 'Ch1', subtasks: ['Audit tables', 'Backfill rows'] }],
			}),
			opCall(2, { op: 'advance', outcome: 'audited 42 legacy tables; found orphan fk_idx_77' }),
			opCall(3, { op: 'advance', outcome: 'backfilled 1.2M rows with checksum_match=true' }),
		]
		const log = makeLog('plan-recall', events)
		const res = orchestrator.searchHistory(log, 'orphan fk_idx_77')
		assert.ok(res.hits >= 1, 'archived chapter outcome is indexed and searchable')
		assert.ok(res.text.includes('fk_idx_77'))
		const res2 = orchestrator.searchHistory(log, 'checksum_match')
		assert.ok(res2.hits >= 1)
		assert.ok(res2.text.includes('checksum_match'))
	})
})
