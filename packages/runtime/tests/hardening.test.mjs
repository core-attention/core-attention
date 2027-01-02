/**
 * Runtime hardening tests:
 *  - P0 `tryLocalFold` cap/budget mismatch regression
 *  - model-window auto-clamping wired through `AttentionOrchestrator`
 *  - per-turn consecutive rejection pause
 *  - non-blocking async `warm()` pre-indexing hook
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { resolveSettings } from '@core-attention/core'
import { AttentionOrchestrator } from '../dist/index.js'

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

function makeHost({ sessionId, events, surface, onCommit, modelWindow } = {}) {
	const commits = []
	const injections = []
	const warnings = []
	const state = { events: events ?? [], surface: surface ?? [] }
	const host = {
		sessionId,
		origin: 'subagent',
		cwd: '/workspace/app',
		get log() {
			return makeLog(sessionId, state.events)
		},
		commits,
		injections,
		warnings,
		classifySurface() {
			return state.surface.map((node) => ({ ...node }))
		},
		isBalancedBefore() {
			return true
		},
		isBalancedAfter() {
			return true
		},
		injectRecallBlock(text) {
			injections.push(text)
		},
		async commitSpan(request) {
			commits.push(request)
			if (onCommit) await onCommit(request, state)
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
				return { shadowedTokenCount: request.shadowedTokens }
			}
			const startIdx = state.surface.findIndex((node) => node.seq >= request.start)
			const endIdx = state.surface.findIndex((node) => node.seq >= request.end)
			const insertAt = Math.max(0, startIdx)
			const removeCount = startIdx === -1 ? 0 : Math.max(1, endIdx - startIdx + 1)
			state.surface.splice(insertAt, removeCount, {
				seq: request.start,
				tokens: 10,
				kind: 'tier',
				tier: request.tier,
				type: 'compaction/summary',
			})
			return { shadowedTokenCount: request.shadowedTokens }
		},
		warn(message, error) {
			warnings.push({ message, error })
		},
	}
	if (modelWindow !== undefined) host.modelWindow = modelWindow
	return host
}

describe('@core-attention/runtime P0 tryLocalFold cap/budget alignment', () => {
	const makeLogText = (perLine, lineCount = 60) => {
		const lines = []
		for (let i = 0; i < lineCount; i += 1) {
			const uniq = Array.from(
				{ length: perLine },
				(_, q) => `w${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${q}x${q % 13}y`,
			).join(' ')
			lines.push(`{"ts":"2026-01-01T00:00:00Z","level":"info","msg":"${uniq}","ms":${10 + i}}`)
		}
		return lines.join('\n')
	}

	it('folds cleanly when budget (7996) is below lightLocalCapTokens (8192)', () => {
		// Ensure the exact settings under test (localShrinkRatio 0.85) are active.
		const settings = resolveSettings(
			{
				localFold: true,
				lightLogFraction: 0.5,
				lightLocalCapTokens: 8192,
				localShrinkRatio: 0.85,
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings })
		assert.equal(orch.settings.plan.localShrinkRatio, 0.85)
		assert.equal(orch.settings.plan.lightLocalCapTokens, 8192)

		// Craft machine output whose own estimate (8305) stays below shadowedTokens
		// (9408), so baseline = 9408, budget = floor(9408 * 0.85) = 7996, while an
		// unconstrained fold at the old lightLocalCapTokens (8192) emitted 8073.
		// The old order (cap 8192 first, budget 7996 second) therefore rejected it.
		const text = makeLogText(80, 40)
		const folded = orch.tryLocalFold(text, 9408, 'MID')
		assert.ok(folded, 'must fold instead of falling back to null')
		assert.ok(folded.tokens <= 7996, `folded tokens ${folded.tokens} must respect the budget 7996`)
		assert.ok(folded.text.includes('== OLDER HISTORY'))
		assert.ok(folded.logFraction >= 0.5)

		assert.equal(Math.floor(9408 * 0.85), 7996)
		assert.ok(orch.tryLocalFold('', 9408, 'MID') === null)
	})

	it('falls back to estimateTokens(text) when shadowedTokens is 0 or invalid', () => {
		const settings = resolveSettings(
			{ localFold: true, lightLogFraction: 0.5, lightLocalCapTokens: 8192, localShrinkRatio: 0.85 },
			{},
		)
		const orch = new AttentionOrchestrator({ settings })
		const text = makeLogText(20, 120)
		for (const bad of [0, Number.NaN, -50]) {
			const folded = orch.tryLocalFold(text, bad, 'MID')
			assert.ok(folded, `shadowedTokens=${bad} should still fold using estimateTokens(text)`)
			assert.ok(folded.tokens > 0)
		}
	})

	it('uses the session preset override plan when sessionId is supplied', () => {
		const orch = new AttentionOrchestrator({ config: { localFold: true } })
		orch.setSessionPreset('fold-sess', 'tight')
		const text = makeLogText(20, 80)
		const viaSession = orch.tryLocalFold(text, 4000, 'MID', '', 'fold-sess')
		const direct = orch.tryLocalFold(text, 4000, 'MID')
		assert.ok(viaSession)
		assert.ok(direct)
		assert.ok(viaSession.tokens > 0)
	})
})

describe('@core-attention/runtime model-window auto-clamping', () => {
	it('clamps default ultra (245K) to fusion (90K) for a 128K model and reports snapshot metadata', () => {
		const orch = new AttentionOrchestrator({
			config: { recall: { enabled: false }, offload: { enabled: false } },
		})
		const host = makeHost({
			sessionId: 'clamp-128k',
			events: [{ seq: 0, kind: 'user/message', text: 'hello' }],
			surface: [],
			modelWindow: () => ({ contextWindow: 128000, maxTokens: 16384 }),
		})
		assert.equal(orch.settings.preset, 'ultra')
		const resolved = orch.effectiveWindowFor(host)
		assert.equal(resolved.clamped, true)
		assert.equal(resolved.clampedFrom, 'ultra')
		assert.equal(resolved.effectivePreset, 'fusion')
		assert.equal(resolved.effectiveCap, 90112)
		assert.equal(resolved.modelContextWindow, 128000)

		const snapshot = orch.windowSnapshot(host)
		assert.equal(snapshot.cap, 90112)
		assert.equal(snapshot.effectivePreset, 'fusion')
		assert.equal(snapshot.clampedFrom, 'ultra')
		assert.equal(snapshot.modelContextWindow, 128000)
		assert.equal(snapshot.overBudget, false)
	})

	it('does not clamp ultra for a 1M model window', () => {
		const orch = new AttentionOrchestrator({ config: { recall: { enabled: false } } })
		const host = makeHost({
			sessionId: 'clamp-1m',
			events: [],
			surface: [],
			modelWindow: () => ({ contextWindow: 1000000, maxTokens: 32768 }),
		})
		const resolved = orch.effectiveWindowFor(host)
		assert.equal(resolved.clamped, false)
		assert.equal(resolved.clampedFrom, null)
		assert.equal(resolved.effectivePreset, 'ultra')
		assert.equal(resolved.effectiveCap, 245760)
		assert.equal(resolved.modelContextWindow, 1000000)

		const snapshot = orch.windowSnapshot(host)
		assert.equal(snapshot.cap, 245760)
		assert.equal(snapshot.effectivePreset, 'ultra')
		assert.equal(snapshot.clampedFrom, null)
		assert.equal(snapshot.modelContextWindow, 1000000)
	})

	it('treats a throwing modelWindow() as unknown (fail-open) and applies no clamp', () => {
		const orch = new AttentionOrchestrator({ config: { recall: { enabled: false } } })
		const host = makeHost({
			sessionId: 'clamp-throw',
			events: [],
			surface: [],
			modelWindow: () => {
				throw new Error('window probe failed')
			},
		})
		const resolved = orch.effectiveWindowFor(host)
		assert.equal(resolved.clamped, false)
		assert.equal(resolved.effectivePreset, 'ultra')
		assert.equal(resolved.modelContextWindow, null)
		assert.equal(orch.windowSnapshot(host).modelContextWindow, null)
	})

	it('uses the clamped cap, guards and auto stop line during handlePressure', async () => {
		// 128K model clamps default ultra (245,760) -> fusion (90,112); auto stop
		// line (~89K..102K) stays above cap so the clamped plan/guards drive compaction.
		const settings = resolveSettings(
			{
				triggerRatio: 1,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 5,
				minShrinkRatio: 0,
				minViableShadowTokens: 100,
				mergeFloorTokens: 100000,
				localFold: false,
				recall: { enabled: false },
				offload: { enabled: false },
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings })
		// Surface: 20K MID + 85K work = 105K, over the clamped fusion cap (90,112)
		// but well under the unclamped ultra cap (245,760).
		const host = makeHost({
			sessionId: 'clamp-pressure',
			events: [
				{ seq: 0, kind: 'assistant/message', text: 'old summary' },
				{ seq: 1, kind: 'user/message', text: 'early work' },
				{ seq: 2, kind: 'assistant/message', text: 'recent tail' },
			],
			surface: [
				{ seq: 0, tokens: 20000, kind: 'tier', tier: 'MID', type: 'compaction/summary' },
				{ seq: 1, tokens: 60000, kind: 'work', tier: null, type: 'user/message' },
				{ seq: 2, tokens: 25000, kind: 'work', tier: null, type: 'assistant/message' },
			],
			modelWindow: () => ({ contextWindow: 128000, maxTokens: 16384 }),
		})

		const decisionCountBefore = orch.ledger.records.length
		await orch.handlePressure(host)
		const decisions = orch.ledger.records.slice(decisionCountBefore).filter((r) => r.kind === 'decision')
		const declineOrCommit = decisions.find((r) => r.action === 'decline' || r.action === 'commit')
		assert.ok(declineOrCommit, 'a pressure decision must be recorded')
		assert.equal(declineOrCommit.cap, 90112, 'decision audit uses the clamped cap')
		assert.equal(declineOrCommit.preset, 'fusion')
		assert.equal(declineOrCommit.clampedFrom, 'ultra')
	})

	it('records effective preset on decisions without clampedFrom when unclamped', async () => {
		const settings = resolveSettings(
			{
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
				triggerRatio: 0.85,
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
			{},
		)
		const orch = new AttentionOrchestrator({ settings })
		const host = makeHost({
			sessionId: 'unclamped-audit',
			events: [],
			surface: [{ seq: 0, tokens: 300, kind: 'work', tier: null, type: 'user/message' }],
			modelWindow: () => ({ contextWindow: 1000000 }),
		})
		await orch.handlePressure(host)
		const decision = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.ok(decision)
		assert.equal(decision.preset, 'ultra')
		assert.equal('clampedFrom' in decision, false, 'unclamped decisions omit clampedFrom')
	})
})

describe('@core-attention/runtime per-turn rejection pause', () => {
	const baseSettings = resolveSettings(
		{
			window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
			triggerRatio: 0.85,
			growthFloorTokens: 0,
			minStepsBetweenTransitions: 0,
			maxTransitionsPerCall: 1,
			maxTransitionsPerTurn: 10,
			minShrinkRatio: 0,
			minViableShadowTokens: 30,
			mergeFloorTokens: 100000,
			localFold: false,
			guards: { retainTailTokens: 0 },
			recall: { enabled: false },
			offload: { enabled: false },
		},
		{},
	)

	it('pauses after 2 consecutive guard rejections and onTurnIdle resets the counter', async () => {
		const guardSettings = resolveSettings(
			{
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
				triggerRatio: 0.85,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 10,
				minShrinkRatio: 0,
				minViableShadowTokens: 30,
				mergeFloorTokens: 100000,
				localFold: false,
				// retainTailTokens forces the 'retains-tail' guard rejection every attempt.
				guards: { retainTailTokens: 5 },
				recall: { enabled: false },
				offload: { enabled: false },
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings: guardSettings })
		const host = makeHost({
			sessionId: 'reject-pause',
			events: [],
			surface: [
				{ seq: 0, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
				{ seq: 1, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
				{ seq: 2, tokens: 300, kind: 'work', tier: null, type: 'assistant/message' },
			],
		})

		// Two guard rejections in the same turn.
		await orch.handlePressure(host)
		await orch.handlePressure(host)
		const decisionsAfterTwo = orch.ledger.records.filter((r) => r.kind === 'decision')
		assert.equal(
			decisionsAfterTwo.filter((r) => r.action === 'decline' && r.reason === 'retains-tail').length,
			2,
		)
		assert.equal(orch._turnRejections.get('reject-pause')?.count, 2)

		// Third non-emergency attempt is paused cleanly (no throw, no new guard probe).
		await orch.handlePressure(host)
		const pausedDecision = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(pausedDecision.action, 'decline')
		assert.equal(pausedDecision.reason, 'turn-rejection-paused')
		const stats = orch.windowFor('reject-pause').stats
		assert.equal(stats['declined_turn-rejection-paused'], 1)
		assert.equal(stats.declined, 3)
		assert.equal(
			orch.ledger.records.filter((r) => r.kind === 'decision' && r.reason === 'retains-tail').length,
			2,
			'paused attempt does not run another guard rejection',
		)

		// Turn idle resets the pause: the next attempt is evaluated again (guard rejected).
		orch.onTurnIdle('reject-pause')
		assert.equal(orch._turnRejections.get('reject-pause'), undefined)
		await orch.handlePressure(host)
		const resumedDecision = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(resumedDecision.reason, 'retains-tail', 'after idle the guard is evaluated again')
	})

	it('treats repeated commit failures as rejections across gate cycles', async () => {
		const orch = new AttentionOrchestrator({ settings: baseSettings })
		const host = makeHost({
			sessionId: 'reject-commit',
			events: [],
			surface: [{ seq: 0, tokens: 300, kind: 'work', tier: null, type: 'user/message' }],
			onCommit: async () => {
				throw new Error('commit boom')
			},
		})

		for (let i = 0; i < 4; i += 1) await orch.handlePressure(host)
		assert.equal(orch._turnRejections.get('reject-commit')?.count, 2)
		const failed = orch.ledger.records.filter((r) => r.kind === 'decision' && r.reason === 'compact-error')
		assert.equal(failed.length, 2, 'fruitless alternates with attempts until two rejections land')

		await orch.handlePressure(host)
		const last = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(last.action, 'decline')
		assert.equal(last.reason, 'turn-rejection-paused')
		assert.equal(host.commits.length, 2, 'paused turn never calls commitSpan again')
	})

	it('a successful commit resets the rejection counter mid-turn', async () => {
		let mode = 'fail'
		const orch = new AttentionOrchestrator({ settings: baseSettings })
		const host = makeHost({
			sessionId: 'reject-reset',
			events: [],
			surface: [{ seq: 0, tokens: 300, kind: 'work', tier: null, type: 'user/message' }],
			onCommit: async () => {
				if (mode === 'fail') {
					mode = 'success'
					throw new Error('first commit fails')
				}
			},
		})
		await orch.handlePressure(host)
		assert.equal(orch._turnRejections.get('reject-reset')?.count, 1)
		// The second call consumes the fruitless flag; the third succeeds and resets.
		await orch.handlePressure(host)
		await orch.handlePressure(host)
		const afterSuccess = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(afterSuccess.action, 'commit')
		assert.equal(orch._turnRejections.get('reject-reset'), undefined, 'a successful commit clears rejection state')
	})

	it('emergency stop-line bypasses the turn-rejection pause', async () => {
		const settings = resolveSettings(
			{
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
				triggerRatio: 0.85,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 10,
				minShrinkRatio: 0,
				minViableShadowTokens: 30,
				mergeFloorTokens: 100000,
				localFold: false,
				guards: { retainTailTokens: 0, stopLineTokens: 150 },
				recall: { enabled: false },
				offload: { enabled: false },
			},
			{},
		)
		let failCommits = true
		const orch = new AttentionOrchestrator({ settings })
		const host = makeHost({
			sessionId: 'reject-emergency',
			events: [],
			surface: [
				{ seq: 0, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
				{ seq: 1, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
				{ seq: 2, tokens: 200, kind: 'work', tier: null, type: 'assistant/message' },
			],
			onCommit: async () => {
				if (failCommits) throw new Error('commit boom')
			},
		})
		// Simulate an already tripped non-emergency rejection for this turn.
		orch._turnRejections.set('reject-emergency', { count: 2, pausedAtStep: 2, pausedAtTokens: 280 })
		assert.ok((orch._turnRejections.get('reject-emergency')?.count ?? 0) >= 2)

		failCommits = false
		const commitsBefore = host.commits.length
		await orch.handlePressure(host)
		assert.ok(host.commits.length > commitsBefore, 'emergency attempt must still try to commit')
		const last = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.equal(last.action, 'commit')
		assert.notEqual(last.reason, 'turn-rejection-paused')
	})

	it('forgetSession clears the rejection state', async () => {
		const orch = new AttentionOrchestrator({ settings: baseSettings })
		orch._turnRejections.set('forget-me', { count: 5, pausedAtStep: 1, pausedAtTokens: 100 })
		orch.forgetSession('forget-me')
		assert.equal(orch._turnRejections.has('forget-me'), false)
	})

	it('a paused turn auto-resumes within the same turn after the step cooldown', async () => {
		const guardSettings = resolveSettings(
			{
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
				triggerRatio: 0.85,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 10,
				minShrinkRatio: 0,
				minViableShadowTokens: 30,
				mergeFloorTokens: 100000,
				localFold: false,
				guards: { retainTailTokens: 5 },
				recall: { enabled: false },
				offload: { enabled: false },
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings: guardSettings })
		const host = makeHost({
			sessionId: 'reject-cooldown-steps',
			events: [],
			surface: [
				{ seq: 0, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
				{ seq: 1, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
				{ seq: 2, tokens: 300, kind: 'work', tier: null, type: 'assistant/message' },
			],
		})

		// Two rejections trip the pause at step 2.
		await orch.handlePressure(host)
		await orch.handlePressure(host)
		assert.equal(orch._turnRejections.get('reject-cooldown-steps')?.count, 2)
		assert.equal(orch._turnRejections.get('reject-cooldown-steps')?.pausedAtStep, 2)

		// Steps 3..6 (< 5 steps elapsed) stay paused cleanly.
		for (let i = 0; i < 4; i += 1) {
			await orch.handlePressure(host)
			const last = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
			assert.equal(last.reason, 'turn-rejection-paused')
		}
		assert.equal(orch._turnRejections.get('reject-cooldown-steps')?.count, 2)

		// Step 7: 5 steps elapsed -> cooldown elapses, compaction planning resumes mid-turn.
		await orch.handlePressure(host)
		const resumed = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.notEqual(resumed.reason, 'turn-rejection-paused', 'cooldown lets the turn resume without onTurnIdle')
		assert.equal(resumed.reason, 'retains-tail', 'resumed attempt runs the guard again')
		// Running the guard once incremented count from 0 to 1; still below the pause limit.
		assert.equal(orch._turnRejections.get('reject-cooldown-steps')?.count, 1)
	})

	it('a paused turn auto-resumes within the same turn after token growth cooldown', async () => {
		const guardSettings = resolveSettings(
			{
				window: { coreMemory: 0, heavy: 0, mid: 100, light: 0, work: 100 },
				triggerRatio: 0.85,
				growthFloorTokens: 0,
				minStepsBetweenTransitions: 0,
				maxTransitionsPerCall: 1,
				maxTransitionsPerTurn: 10,
				minShrinkRatio: 0,
				minViableShadowTokens: 30,
				mergeFloorTokens: 100000,
				localFold: false,
				guards: { retainTailTokens: 5 },
				recall: { enabled: false },
				offload: { enabled: false },
			},
			{},
		)
		const orch = new AttentionOrchestrator({ settings: guardSettings })
		const surface = [
			{ seq: 0, tokens: 40, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 1, tokens: 40, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 2, tokens: 300, kind: 'work', tier: null, type: 'assistant/message' },
		]
		const host = makeHost({
			sessionId: 'reject-cooldown-tokens',
			events: [],
			surface,
		})
		await orch.handlePressure(host)
		await orch.handlePressure(host)
		assert.equal(orch._turnRejections.get('reject-cooldown-tokens')?.count, 2)

		// One paused step at the same size.
		await orch.handlePressure(host)
		assert.equal(orch.ledger.records.filter((r) => r.kind === 'decision').at(-1).reason, 'turn-rejection-paused')

		// Grow accounted tokens by >= 16_384 on the next step (only 1 step elapsed).
		surface[2].tokens += 16_384
		await orch.handlePressure(host)
		const resumed = orch.ledger.records.filter((r) => r.kind === 'decision').at(-1)
		assert.notEqual(resumed.reason, 'turn-rejection-paused', 'token growth cooldown resumes mid-turn')
	})
})

describe('@core-attention/runtime async warm() pre-indexing hook', () => {
	it('observeStep triggers logIndex.warm which fires retriever.warm() fire-and-forget', async () => {
		let warmCalls = 0
		let syncDone = false
		const orch = new AttentionOrchestrator({
			config: { recall: { enabled: true, injectTopK: 1 }, window: { work: 100000 } },
			retrieverFactory: () => ({
				add() {},
				search() {
					return []
				},
				async warm() {
					warmCalls += 1
					await Promise.resolve()
					syncDone = true
				},
			}),
		})
		const host = makeHost({
			sessionId: 'warm-1',
			events: [{ seq: 0, kind: 'user/message', text: 'hello world' }],
			surface: [{ seq: 0, tokens: 20, kind: 'work', tier: null, type: 'user/message' }],
		})
		// observeStep is synchronous and returns before the async warm resolves.
		orch.observeStep(host)
		assert.equal(warmCalls, 1, 'retriever.warm() invoked synchronously by observeStep')
		assert.equal(orch.logIndex.sessions.has('warm-1'), true, 'events indexed immediately')
		assert.equal(orch.logIndex.docsFor(host.log).length, 1)
		await new Promise((r) => setTimeout(r, 0))
		assert.equal(syncDone, true, 'background warm completed after microtask flush')
	})

	it('a rejecting retriever.warm() never throws synchronously or causes unhandled rejection', async () => {
		const unhandled = []
		const onUnhandled = (reason) => unhandled.push(reason)
		process.on('unhandledRejection', onUnhandled)
		try {
			const orch = new AttentionOrchestrator({
				config: { recall: { enabled: true }, window: { work: 100000 } },
				retrieverFactory: () => ({
					add() {},
					search() {
						return []
					},
					warm() {
						return Promise.reject(new Error('embedding warm failed'))
					},
				}),
			})
			const host = makeHost({
				sessionId: 'warm-reject',
				events: [{ seq: 0, kind: 'user/message', text: 'hello' }],
				surface: [{ seq: 0, tokens: 20, kind: 'work', tier: null, type: 'user/message' }],
			})
			assert.doesNotThrow(() => orch.observeStep(host))
			// Synchronous throw from warm() is swallowed too.
			const orch2 = new AttentionOrchestrator({
				config: { recall: { enabled: true }, window: { work: 100000 } },
				retrieverFactory: () => ({
					add() {},
					search() {
						return []
					},
					warm() {
						throw new Error('sync warm boom')
					},
				}),
			})
			assert.doesNotThrow(() => orch2.observeStep(host))
			await new Promise((r) => setTimeout(r, 10))
			assert.deepEqual(unhandled, [], 'no unhandled rejection surfaces')
		} finally {
			process.off('unhandledRejection', onUnhandled)
		}
	})

	it('observeStep does not call warm when observeOnly or recall is disabled', () => {
		let warmCalls = 0
		const factory = () => ({
			add() {},
			search() {
				return []
			},
			warm() {
				warmCalls += 1
			},
		})
		const hostFor = (sessionId, modelWindow) =>
			makeHost({
				sessionId,
				events: [{ seq: 0, kind: 'user/message', text: 'hello' }],
				surface: [],
				modelWindow,
			})

		// recall disabled
		const orchA = new AttentionOrchestrator({ config: { recall: { enabled: false } }, retrieverFactory: factory })
		orchA.observeStep(hostFor('warm-disabled', () => ({ contextWindow: 1000000 })))
		assert.equal(warmCalls, 0)

		// observeOnly
		const orchB = new AttentionOrchestrator({
			config: { recall: { enabled: true }, observeOnly: true },
			retrieverFactory: factory,
		})
		orchB.observeStep(hostFor('warm-observe', () => ({ contextWindow: 1000000 })))
		assert.equal(warmCalls, 0)
	})
})
