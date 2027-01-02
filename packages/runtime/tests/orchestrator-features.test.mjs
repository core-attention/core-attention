/**
 * Runtime orchestrator features: debug event emission, per-session freeze,
 * temporary presets, and hot reconfigure with resource release.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveSettings } from '@core-attention/core'
import { AttentionOrchestrator, LogIndex } from '../dist/index.js'

const root = mkdtempSync(join(tmpdir(), 'core-attention-orch-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

function readJsonl(path) {
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line))
}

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

function makeHost({ sessionId, events, surface, onCommit } = {}) {
	const commits = []
	const injections = []
	const warnings = []
	const state = { events: events ?? [], surface: surface ?? [] }
	const host = {
		sessionId: sessionId ?? 'sess-1',
		origin: 'subagent',
		cwd: '/workspace/app',
		get log() {
			return makeLog(host.sessionId, state.events)
		},
		get events() {
			return state.events
		},
		get surface() {
			return state.surface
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
				if (idx === -1) throw new Error('missing offload node')
				state.surface.splice(idx, 1, {
					seq: request.seq,
					tokens: 10,
					kind: 'work',
					tier: null,
					type: 'offload',
				})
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
	return host
}

test('orchestrator emits window/decision/transition/offload/recall debug records with redacted previews', async () => {
	const debugPath = join(root, 'emission', 'debug.jsonl')
	const secret = 'sk-super-secret-debug-123'
	const settings = resolveSettings(
		{
			window: { coreMemory: 0, heavy: 10, mid: 10, light: 0, work: 100 },
			triggerRatio: 1,
			growthFloorTokens: 0,
			minStepsBetweenTransitions: 0,
			maxTransitionsPerCall: 1,
			maxTransitionsPerTurn: 5,
			minShrinkRatio: 0,
			minViableShadowTokens: 1,
			mergeFloorTokens: 1,
			localFold: false,
			guards: { retainTailTokens: 0 },
			recall: { enabled: true, injectTopK: 1, maxBlockTokens: 200 },
			offload: { enabled: true, thresholdTokens: 50, errorThresholdTokens: 50 },
			debug: {
				enabled: true,
				level: 'verbose',
				path: debugPath,
				includeContent: true,
				maxPreviewChars: 24,
			},
		},
		{},
	)
	const orchestrator = new AttentionOrchestrator({ settings })
	const events = [
		{ seq: 0, kind: 'user/message', text: `needle alpha-991 ${secret} keep context` },
		{ seq: 1, kind: 'assistant/message', text: 'worked on it' },
		{ seq: 2, kind: 'tool/result', name: 'bash', text: 'large tool output '.repeat(400) },
	]
	const host = makeHost({
		sessionId: 'sess-debug',
		events,
		surface: [
			{ seq: 0, tokens: 120, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 1, tokens: 120, kind: 'work', tier: null, type: 'assistant/message' },
			{ seq: 2, tokens: 2000, kind: 'work', tier: null, type: 'tool/result' },
		],
	})

	orchestrator.observeStep(host)
	await orchestrator.handlePressure(host)
	await orchestrator.handlePressure(host)

	const records = readJsonl(debugPath)
	const kinds = new Set(records.map((r) => r.kind))
	for (const kind of ['window', 'decision', 'transition', 'offload', 'recall']) {
		assert.ok(kinds.has(kind), `debug records include kind ${kind}`)
	}
	assert.ok(records.every((r) => r.v === 1 && typeof r.ts === 'number'))

	const windowSummary = records.find((r) => r.kind === 'window' && r.total !== undefined)
	assert.equal(windowSummary.sessionId, 'sess-debug')
	assert.equal(typeof windowSummary.cap, 'number')
	assert.equal(typeof windowSummary.overBudget, 'boolean')
	assert.ok(Array.isArray(windowSummary.nodes ?? []) || windowSummary.tierTokens !== undefined)
	const windowVerbose = records.find((r) => r.kind === 'window' && Array.isArray(r.nodes))
	assert.ok(windowVerbose, 'verbose window record includes node classification')
	assert.ok(windowVerbose.nodes.every((node) => !('text' in node)))

	const transition = records.find((r) => r.kind === 'transition')
	assert.ok(transition)
	assert.equal(transition.op, 'demote')
	assert.equal(transition.to, 'MID')
	assert.ok(Array.isArray(transition.span))
	assert.equal(typeof transition.fromTokens, 'number')
	assert.ok('shadowedTokens' in transition)

	const offloadEvaluate = records.find((r) => r.kind === 'offload' && r.phase === 'evaluate')
	assert.ok(offloadEvaluate, 'verbose offload evaluation record')
	const offloadCommit = records.find((r) => r.kind === 'offload' && r.phase === 'commit')
	assert.ok(offloadCommit)
	assert.equal(offloadCommit.seq, 2)
	assert.equal(typeof offloadCommit.tokens, 'number')
	assert.equal(typeof offloadCommit.previewChars, 'number')
	assert.equal(typeof offloadCommit.reason, 'string')
	assert.equal(offloadCommit.contentPreview.length, 24)

	const recall = records.find((r) => r.kind === 'recall' && r.queryHash !== undefined)
	assert.ok(recall)
	assert.equal(recall.sessionId, 'sess-debug')
	assert.equal(typeof recall.queryChars, 'number')
	assert.equal(typeof recall.topK, 'number')
	assert.equal(typeof recall.hits, 'number')
	assert.equal(typeof recall.injected, 'boolean')
	assert.equal(typeof recall.injectionChars, 'number')
	assert.equal(typeof recall.retriever, 'string')
	assert.equal(recall.queryPreview.length, 24)
	assert.equal(JSON.stringify(records).includes(secret), false, 'secret never appears in debug JSONL')
	assert.equal(
		JSON.stringify(records).includes('large tool output large tool output large tool output'),
		false,
		'full content is never recorded',
	)

	const decisions = records.filter((r) => r.kind === 'decision')
	assert.ok(decisions.some((r) => r.action === 'commit'))
	assert.ok(decisions.some((r) => r.action === 'decline'))
	assert.ok(
		decisions.some((r) => r.phase === 'candidate' || r.phase === 'guard'),
		'verbose decision records include candidate/guard detail',
	)
})

test('session freeze skips handlePressure entirely and can be resumed', async () => {
	const settings = resolveSettings(
		{
			window: { coreMemory: 0, heavy: 10, mid: 10, light: 0, work: 100 },
			triggerRatio: 1,
			growthFloorTokens: 0,
			minStepsBetweenTransitions: 0,
			maxTransitionsPerCall: 1,
			minShrinkRatio: 0,
			minViableShadowTokens: 1,
			guards: { retainTailTokens: 0 },
			recall: { enabled: true, injectTopK: 1 },
			offload: { enabled: true, thresholdTokens: 50 },
		},
		{},
	)
	const orchestrator = new AttentionOrchestrator({ settings })
	const host = makeHost({
		sessionId: 'sess-freeze',
		events: [
			{ seq: 0, kind: 'user/message', text: 'needle alpha-991' },
			{ seq: 1, kind: 'tool/result', name: 'bash', text: 'current tool output' },
			{ seq: 2, kind: 'user/message', text: 'archived needle alpha-991 detail' },
		],
		surface: [
			{ seq: 0, tokens: 200, kind: 'work', tier: null, type: 'user/message' },
			{ seq: 1, tokens: 200, kind: 'work', tier: null, type: 'tool/result' },
		],
	})

	assert.equal(orchestrator.isSessionFrozen('sess-freeze'), false)
	orchestrator.setSessionFrozen('sess-freeze', true)
	assert.equal(orchestrator.isSessionFrozen('sess-freeze'), true)

	assert.equal(await orchestrator.handlePressure(host), null)
	assert.equal(host.commits.length, 0, 'frozen session does not compact or offload')
	assert.equal(host.injections.length, 0, 'frozen session does not inject recall')

	// observeStep remains read-only while frozen.
	assert.doesNotThrow(() => orchestrator.observeStep(host))

	orchestrator.setSessionFrozen('sess-freeze', false)
	assert.equal(orchestrator.isSessionFrozen('sess-freeze'), false)
	await orchestrator.handlePressure(host)
	assert.ok(host.commits.length > 0, 'unfrozen session resumes pressure handling')
	assert.ok(host.injections.length > 0, 'unfrozen session resumes recall injection')
})

test('temporary preset overrides only the target session and clears back to global plan', () => {
	const orchestrator = new AttentionOrchestrator({ config: {} })
	const s1 = makeHost({ sessionId: 'sess-p1', events: [], surface: [] })
	const s2 = makeHost({ sessionId: 'sess-p2', events: [], surface: [] })

	const before = orchestrator.windowSnapshot(s1)
	assert.equal(before.cap, 245760)
	assert.equal(before.effectivePreset, 'ultra')
	assert.equal(before.clampedFrom, null)
	assert.equal(before.modelContextWindow, null)

	orchestrator.windowFor('sess-p1').stats.demotions = 4
	orchestrator.setSessionPreset('sess-p1', 'tight')
	assert.equal(orchestrator.getSessionPreset('sess-p1'), 'tight')
	assert.equal(orchestrator.effectivePresetFor('sess-p1'), 'tight')
	assert.equal(orchestrator.effectivePresetFor('sess-p2'), 'ultra')

	assert.equal(orchestrator.windowSnapshot(s1).cap, 45056)
	assert.equal(orchestrator.windowSnapshot(s1).effectivePreset, 'tight')
	assert.equal(orchestrator.windowSnapshot(s2).cap, 245760, 'other sessions keep the global plan')
	assert.equal(orchestrator.windowFor('sess-p1').stats.demotions, 4, 'stats survive preset override')

	orchestrator.setSessionPreset('sess-p1', 'fusion')
	assert.equal(orchestrator.windowSnapshot(s1).cap, 90112)
	assert.equal(orchestrator.windowSnapshot(s1).effectivePreset, 'fusion')
	assert.equal(orchestrator.windowFor('sess-p1').stats.demotions, 4)

	orchestrator.setSessionPreset('sess-p1', 'long')
	assert.equal(orchestrator.windowSnapshot(s1).cap, 163840)

	orchestrator.setSessionPreset('sess-p1', 'observe')
	assert.equal(orchestrator.effectiveSettingsFor('sess-p1').observeOnly, true)
	assert.equal(orchestrator.windowSnapshot(s1).cap, 245760)

	orchestrator.setSessionPreset('sess-p1', null)
	assert.equal(orchestrator.getSessionPreset('sess-p1'), null)
	assert.equal(orchestrator.effectiveSettingsFor('sess-p1').observeOnly, false)
	assert.equal(orchestrator.windowSnapshot(s1).cap, 245760)

	assert.throws(() => orchestrator.setSessionPreset('sess-p1', 'nope'), RangeError)
	assert.throws(() => orchestrator.setSessionPreset('', 'tight'), RangeError)
})

test('reconfigure hot-applies plan/guards/offload/recall/coreMemory/ledger/debug and preserves stats', async () => {
	const ledgerA = join(root, 'ledger-a.jsonl')
	const ledgerB = join(root, 'ledger-b.jsonl')
	const debugA = join(root, 'debug-a.jsonl')
	const debugB = join(root, 'debug-b.jsonl')
	const initial = resolveSettings(
		{
			window: { coreMemory: 20, heavy: 10, mid: 10, light: 0, work: 100 },
			recall: { salienceWeight: 0.35, halfLifeSeqs: 512 },
			ledger: { path: ledgerA },
			debug: { enabled: true, path: debugA },
		},
		{},
	)
	const orchestrator = new AttentionOrchestrator({ settings: initial })
	const s1 = makeHost({ sessionId: 'sess-r1', events: [], surface: [] })
	orchestrator.windowFor('sess-r1').stats.merges = 3
	assert.equal(orchestrator.windowSnapshot(s1).cap, 140)
	orchestrator.ledger.decision({ action: 'decline', reason: 'before' })
	orchestrator.observeStep(s1)
	const ledgerACount = readJsonl(ledgerA).length

	const next = resolveSettings(
		{
			window: { coreMemory: 40, heavy: 20, mid: 20, light: 0, work: 500 },
			guards: { retainTailTokens: 777 },
			offload: { enabled: true, thresholdTokens: 55 },
			recall: {
				enabled: true,
				topK: 2,
				injectTopK: 1,
				salienceWeight: 0.1,
				halfLifeSeqs: 100,
				embedding: { enabled: true, baseURL: 'http://localhost:9/v1', model: 'm' },
			},
			ledger: { path: ledgerB, maxBytes: 4096, rotateKeep: 1 },
			debug: { enabled: true, path: debugB },
		},
		{},
	)
	const result = orchestrator.reconfigure(next)
	assert.deepEqual(result.requiresReload, ['recall.embedding'])

	assert.equal(orchestrator.settings, next)
	assert.equal(orchestrator.guards.retainTailTokens, 777)
	assert.equal(orchestrator.offload.enabled, true)
	assert.equal(orchestrator.offload.thresholdTokens, 55)
	assert.equal(orchestrator.logIndex.salienceWeight, 0.1)
	assert.equal(orchestrator.logIndex.halfLifeSeqs, 100)
	assert.equal(orchestrator.coreMemory.maxTokens, 40)
	assert.equal(orchestrator.ledger.path, ledgerB)
	assert.equal(orchestrator.ledger.maxBytes, 4096)
	assert.equal(orchestrator.ledger.rotateKeep, 1)
	assert.equal(orchestrator.windowFor('sess-r1').stats.merges, 3, 'per-session stats survive reconfigure')
	assert.equal(orchestrator.windowSnapshot(s1).cap, 580)

	orchestrator.ledger.decision({ action: 'commit', reason: 'after' })
	assert.equal(
		orchestrator.ledger.records.filter((record) => record.kind === 'decision').length,
		2,
		'ledger memory records are preserved',
	)
	assert.equal(readJsonl(ledgerA).length, ledgerACount, 'old ledger file no longer receives records')
	assert.equal(readJsonl(ledgerB).length, 1, 'new ledger records go to the new path')

	orchestrator.observeStep(s1)
	assert.equal(existsSync(debugB), true, 'debug records use the new path after reconfigure')
	assert.equal(existsSync(debugA), true)
})

test('reconfigure swaps retriever factory, disposes old retrievers, and returns no reload when provided', async () => {
	let disposedA = 0
	let searchesA = 0
	const factoryA = () => ({
		add() {},
		search() {
			searchesA += 1
			return [{ id: '0', score: 1 }]
		},
		dispose() {
			disposedA += 1
		},
	})
	const orchestrator = new AttentionOrchestrator({
		config: { window: { work: 1000 } },
		retrieverFactory: factoryA,
		retrieverMode: 'custom-a',
	})
	const events = [
		{ seq: 0, kind: 'user/message', text: 'alpha-991 first' },
		{ seq: 1, kind: 'user/message', text: 'alpha-991 second' },
	]
	const log = makeLog('sess-embed', events)
	const first = await orchestrator.searchHistoryAsync(log, 'alpha-991')
	assert.equal(first.hits, 1)
	assert.ok(first.text.includes('first'))
	assert.equal(searchesA, 1)

	const next = resolveSettings(
		{
			window: { work: 1000 },
			recall: { embedding: { enabled: true, baseURL: 'http://localhost:9/v1', model: 'm2' } },
		},
		{},
	)
	const factoryB = () => ({
		add() {},
		search() {
			return [{ id: '1', score: 2 }]
		},
		dispose() {},
	})
	const result = orchestrator.reconfigure(next, { retrieverFactory: factoryB, retrieverMode: 'hybrid(m2)' })
	assert.deepEqual(result.requiresReload, [])
	assert.equal(disposedA, 1, 'old session retriever was disposed')
	assert.equal(orchestrator.retrieverMode, 'hybrid(m2)')

	// LogIndex cleared cached docs and re-indexed lazily with the new retriever.
	const second = await orchestrator.searchHistoryAsync(log, 'alpha-991')
	assert.equal(second.hits, 1)
	assert.ok(second.text.includes('second'))
	assert.equal(searchesA, 1, 'old retriever is not called again')

	// setRetrieverFactory is also exposed directly for adapter convenience.
	let disposedB = 0
	orchestrator.setRetrieverFactory(
		() => ({
			add() {},
			search() {
				return [{ id: '0', score: 1 }]
			},
			dispose() {
				disposedB += 1
			},
		}),
		'hybrid-direct',
	)
	assert.equal(orchestrator.retrieverMode, 'hybrid-direct')
	await orchestrator.searchHistoryAsync(log, 'alpha-991')
	assert.equal(disposedB, 0)
	orchestrator.logIndex.forget('sess-embed')
	assert.equal(disposedB, 1)
})

test('LogIndex.reconfigure disposes per-session retrievers when the factory changes only', () => {
	let disposed = 0
	const factoryA = () => ({
		add() {},
		search() {
			return [{ id: '0', score: 1 }]
		},
		dispose() {
			disposed += 1
		},
	})
	const index = new LogIndex({ retrieverFactory: factoryA, salienceWeight: 0.3 })
	const log = makeLog('s-reconf', [{ seq: 0, kind: 'user/message', text: 'hello world' }])
	index.search(log, 'hello')
	assert.equal(index.sessions.size, 1)
	index.reconfigure({ salienceWeight: 0.5 })
	assert.equal(index.sessions.size, 1, 'non-factory update keeps cached sessions')
	assert.equal(disposed, 0)
	assert.equal(index.salienceWeight, 0.5)
	index.reconfigure({ retrieverFactory: undefined })
	assert.equal(index.sessions.size, 0)
	assert.equal(disposed, 1)
	assert.equal(typeof index.retrieverFactory, 'function')
})
