/**
 * Tests for the `/api/core-attention/*` host routes with fake sessions,
 * stubbed fetch, temp files, and a mock connection fetch registrar.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveSettings } from '@core-attention/core'
import { AttentionOrchestrator } from '@core-attention/runtime'

import { DshSessionLogPort } from '../dist/dsh-log-port.js'
import {
	ROUTE_PATHS,
	ROUTE_PREFIX,
	createRouteHandlers,
	registerHostRoutes,
	tailLines,
} from '../dist/routes.js'
import { UpdateChecker } from '../dist/update-checker.js'

const root = mkdtempSync(join(tmpdir(), 'core-attention-routes-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

function makeSession(id, events = []) {
	return {
		id,
		seq: events.length,
		header: { origin: 'subagent', cwd: '/workspace/app' },
		surface: { nodes: [] },
		eventAt(seq) {
			return events[seq] ?? null
		},
		deriveEventMessage(event) {
			if (!event) return null
			if (event.type === 'user/message') return { content: event.data?.content }
			return event.data?.message ?? null
		},
		append() {},
	}
}

function makeHost(session, { tokens = 5000 } = {}) {
	return {
		sessionId: String(session.id),
		origin: 'subagent',
		cwd: '/workspace/app',
		log: new DshSessionLogPort(session),
		classifySurface: () => [{ seq: 0, tokens, kind: 'work', tier: null, type: 'user/message' }],
		isBalancedBefore: () => true,
		isBalancedAfter: () => true,
		injectRecallBlock() {},
		async commitSpan() {
			return {}
		},
		warn() {},
	}
}

function makeDeps(overrides = {}) {
	const settings = overrides.settings ?? resolveSettings({}, {})
	const orchestrator = overrides.orchestrator ?? new AttentionOrchestrator({ settings })
	const sessions = overrides.sessions ?? new Map()
	const deps = {
		version: '9.9.9',
		orchestrator,
		getSettings: () => settings,
		getEnv: () => ({}),
		getWarnings: () => settings.warnings,
		getRequiresReload: () => [],
		getSession: (id) => sessions.get(String(id)),
		snapshotSession: (session) => orchestrator.windowSnapshot(makeHost(session)),
		warn: () => {},
		...overrides,
	}
	return { deps, settings, orchestrator, sessions }
}

async function post(handler, body = {}, { raw, url = `${ROUTE_PREFIX}/test` } = {}) {
	const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body) }
	const res = await handler(new Request(`http://localhost${url}`, init))
	return { status: res.status, body: await res.json() }
}

test('/status returns version, secret-free summary, warnings, resolved paths, ui, requiresReload', async () => {
	const secret = 'sk-status-secret-123456'
	const settings = resolveSettings(
		{
			preset: 'tight',
			recall: { embedding: { enabled: true, baseURL: 'http://localhost:9000/v1', model: 'm', apiKey: secret } },
			ledger: { path: '' },
			debug: { enabled: true, level: 'verbose' },
			update: { channel: 'beta' },
			ui: { settingsMode: 'advanced' },
		},
		{},
	)
	const env = { DSH_HOME: join(root, 'dsh-home') }
	let refreshCalls = 0
	const { deps } = makeDeps({
		settings,
		getEnv: () => env,
		getRequiresReload: () => ['recall.enabled'],
		refreshConfig: () => {
			refreshCalls += 1
			return { changed: false, requiresReload: [] }
		},
	})
	const handlers = createRouteHandlers(deps)
	const { status, body } = await post(handlers[ROUTE_PATHS.status], {})
	assert.equal(status, 200)
	assert.equal(refreshCalls, 1)
	assert.equal(body.ok, true)
	const value = body.value
	assert.equal(value.version, '9.9.9')
	assert.equal(value.effectiveSettings.preset, 'tight')
	assert.equal(value.effectiveSettings.recall.embedding.hasApiKey, true)
	assert.deepEqual(value.effectiveSettings.recall.embedding.apiKeyEnv === '', true)
	assert.equal(JSON.stringify(body).includes(secret), false, 'status never returns the raw API key')
	assert.deepEqual(value.warnings, [])
	assert.equal(value.resolvedPaths.ledger, '')
	assert.equal(
		value.resolvedPaths.debug,
		join(env.DSH_HOME, 'storages', 'core-attention', 'debug.jsonl'),
	)
	assert.deepEqual(value.requiresReload, ['recall.enabled'])
	assert.deepEqual(value.ui, { showStatusPill: true, settingsMode: 'advanced' })

	// Custom debug.path is used verbatim.
	const custom = resolveSettings({ debug: { path: '/tmp/custom-debug.jsonl' } }, {})
	const customHandlers = createRouteHandlers(makeDeps({ settings: custom, getEnv: () => env }).deps)
	const customBody = await post(customHandlers[ROUTE_PATHS.status], {})
	assert.equal(customBody.body.value.resolvedPaths.debug, '/tmp/custom-debug.jsonl')
})

test('/session-status reports snapshot, freeze/preset state, and truncated core memory preview', async () => {
	const settings = resolveSettings({}, {})
	const orchestrator = new AttentionOrchestrator({ settings })
	const session = makeSession('sess-1', [
		{ type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }] } },
	])
	orchestrator.updateCoreMemory(new DshSessionLogPort(session), 'M'.repeat(1200))
	const sessions = new Map([['sess-1', session]])
	let snapshotCalls = 0
	const deps = makeDeps({
		settings,
		orchestrator,
		sessions,
		snapshotSession: (s) => {
			snapshotCalls += 1
			return orchestrator.windowSnapshot(makeHost(s, { tokens: 5000 }))
		},
	}).deps
	const handlers = createRouteHandlers(deps)

	const { status, body } = await post(handlers[ROUTE_PATHS.sessionStatus], { sessionId: 'sess-1' })
	assert.equal(status, 200)
	assert.equal(snapshotCalls, 1)
	assert.equal(body.ok, true)
	const value = body.value
	assert.equal(value.sessionId, 'sess-1')
	assert.equal(value.available, true)
	assert.equal(typeof value.asOf, 'number')
	assert.equal(value.total, 5000)
	assert.equal(value.cap, 245760)
	assert.equal(value.overBudget, false)
	assert.equal(typeof value.tiers, 'object')
	assert.equal(typeof value.transitions, 'object')
	assert.equal(typeof value.declined, 'object')
	assert.equal(value.saturated, false)
	assert.equal(value.frozen, false)
	assert.equal(value.overridePreset, null)
	assert.equal(value.effectivePreset, 'ultra')
	assert.equal(value.clampedFrom, null)
	assert.equal(value.modelContextWindow, null)
	assert.equal(value.coreMemory.length, 600)
	assert.ok(value.coreMemory.startsWith('MMMM'))

	const unknown = await post(handlers[ROUTE_PATHS.sessionStatus], { sessionId: 'missing' })
	assert.equal(unknown.status, 200)
	assert.deepEqual(unknown.body, { ok: true, value: { sessionId: 'missing', available: false } })

	const invalid = await post(handlers[ROUTE_PATHS.sessionStatus], {})
	assert.equal(invalid.status, 400)
	assert.equal(invalid.body.ok, false)
	assert.equal(invalid.body.error.code, 'invalid-request')
})

test('/session-control freezes/unfreezes and sets/clears a temporary preset', async () => {
	const settings = resolveSettings({}, {})
	const orchestrator = new AttentionOrchestrator({ settings })
	const session = makeSession('sess-1')
	const sessions = new Map([['sess-1', session]])
	const deps = makeDeps({
		settings,
		orchestrator,
		sessions,
		snapshotSession: (s) => orchestrator.windowSnapshot(makeHost(s, { tokens: 1234 })),
	}).deps
	const handlers = createRouteHandlers(deps)

	const freeze = await post(handlers[ROUTE_PATHS.sessionControl], { sessionId: 'sess-1', action: 'freeze' })
	assert.equal(freeze.status, 200)
	assert.equal(freeze.body.ok, true)
	assert.equal(freeze.body.value.frozen, true)
	assert.equal(freeze.body.value.overridePreset, null)
	assert.equal(orchestrator.isSessionFrozen('sess-1'), true)

	const statusFrozen = await post(handlers[ROUTE_PATHS.sessionStatus], { sessionId: 'sess-1' })
	assert.equal(statusFrozen.body.value.frozen, true)

	const unfreeze = await post(handlers[ROUTE_PATHS.sessionControl], { sessionId: 'sess-1', action: 'unfreeze' })
	assert.equal(unfreeze.body.value.frozen, false)
	assert.equal(orchestrator.isSessionFrozen('sess-1'), false)

	const setPreset = await post(handlers[ROUTE_PATHS.sessionControl], {
		sessionId: 'sess-1',
		action: 'set-preset',
		preset: 'tight',
	})
	assert.equal(setPreset.body.value.overridePreset, 'tight')
	assert.equal(setPreset.body.value.effectivePreset, 'tight')
	const statusTight = await post(handlers[ROUTE_PATHS.sessionStatus], { sessionId: 'sess-1' })
	assert.equal(statusTight.body.value.cap, 45056)
	assert.equal(statusTight.body.value.effectivePreset, 'tight')
	assert.equal(statusTight.body.value.overridePreset, 'tight')

	const clear = await post(handlers[ROUTE_PATHS.sessionControl], {
		sessionId: 'sess-1',
		action: 'clear-preset',
	})
	assert.equal(clear.body.value.overridePreset, null)
	assert.equal(clear.body.value.effectivePreset, 'ultra')
	const statusCleared = await post(handlers[ROUTE_PATHS.sessionStatus], { sessionId: 'sess-1' })
	assert.equal(statusCleared.body.value.cap, 245760)

	const badAction = await post(handlers[ROUTE_PATHS.sessionControl], { sessionId: 'sess-1', action: 'explode' })
	assert.equal(badAction.status, 400)
	assert.equal(badAction.body.error.code, 'invalid-action')

	const badPreset = await post(handlers[ROUTE_PATHS.sessionControl], {
		sessionId: 'sess-1',
		action: 'set-preset',
		preset: 'nope',
	})
	assert.equal(badPreset.status, 400)
	assert.equal(badPreset.body.error.code, 'invalid-preset')

	const missingPreset = await post(handlers[ROUTE_PATHS.sessionControl], {
		sessionId: 'sess-1',
		action: 'set-preset',
	})
	assert.equal(missingPreset.status, 400)
	assert.equal(missingPreset.body.error.code, 'invalid-preset')

	const missingSession = await post(handlers[ROUTE_PATHS.sessionControl], {
		sessionId: 'missing',
		action: 'freeze',
	})
	assert.equal(missingSession.status, 404)
	assert.equal(missingSession.body.ok, false)
	assert.equal(missingSession.body.error.code, 'session-not-found')
})

test('/storage/stats, /debug/tail, and /debug/clear report and manage files without creating them', async () => {
	const ledgerPath = join(root, 'ledger.jsonl')
	const debugPath = join(root, 'debug.jsonl')
	writeFileSync(ledgerPath, '{"kind":"window"}\n')
	const debugLines = ['{"v":1,"kind":"window"}', '{"v":1,"kind":"decision"}', '{"v":1,"kind":"transition"}']
	writeFileSync(debugPath, `${debugLines.join('\n')}\n`)

	const settings = resolveSettings(
		{ ledger: { path: ledgerPath, maxBytes: 2048, rotateKeep: 5 }, debug: { enabled: true, path: debugPath, maxBytes: 1234, rotateKeep: 4 } },
		{},
	)
	const { deps } = makeDeps({ settings })
	const handlers = createRouteHandlers(deps)

	const stats = await post(handlers[ROUTE_PATHS.storageStats], {})
	assert.equal(stats.status, 200)
	const value = stats.body.value
	assert.equal(value.ledger.path, ledgerPath)
	assert.equal(value.ledger.resolvedPath, ledgerPath)
	assert.equal(value.ledger.exists, true)
	assert.equal(value.ledger.bytes, statSync(ledgerPath).size)
	assert.equal(value.ledger.maxBytes, 2048)
	assert.equal(value.ledger.rotateKeep, 5)
	assert.equal(value.debug.path, debugPath)
	assert.equal(value.debug.resolvedPath, debugPath)
	assert.equal(value.debug.exists, true)
	assert.equal(value.debug.bytes, statSync(debugPath).size)
	assert.equal(value.debug.lines, 3)
	assert.equal(value.debug.maxBytes, 1234)
	assert.equal(value.debug.rotateKeep, 4)
	assert.deepEqual(value.storage, { maxBytes: 2048, rotateKeep: 5 })

	const tail2 = await post(handlers[ROUTE_PATHS.debugTail], { lines: 2 })
	assert.equal(tail2.body.ok, true)
	assert.deepEqual(tail2.body.value.lines, debugLines.slice(-2))
	assert.equal(tail2.body.value.bytes, statSync(debugPath).size)
	assert.equal(tail2.body.value.path, debugPath)

	const tailClamp = await post(handlers[ROUTE_PATHS.debugTail], { lines: 0 })
	assert.deepEqual(tailClamp.body.value.lines, debugLines.slice(-1))
	const tailAll = await post(handlers[ROUTE_PATHS.debugTail], { lines: 999 })
	assert.equal(tailAll.body.value.lines.length, 3)

	const cleared = await post(handlers[ROUTE_PATHS.debugClear], {})
	assert.equal(cleared.status, 200)
	assert.deepEqual(cleared.body.value, { cleared: true, path: debugPath })
	assert.equal(statSync(debugPath).size, 0)
	const clearedAgain = await post(handlers[ROUTE_PATHS.debugClear], {})
	assert.deepEqual(clearedAgain.body.value, { cleared: true, path: debugPath })

	// Missing debug file: tail returns empty, clear is idempotent and creates nothing.
	const missingPath = join(root, 'missing', 'debug.jsonl')
	const missingSettings = resolveSettings({ debug: { path: missingPath } }, {})
	const missingHandlers = createRouteHandlers(makeDeps({ settings: missingSettings }).deps)
	const emptyTail = await post(missingHandlers[ROUTE_PATHS.debugTail], {})
	assert.deepEqual(emptyTail.body.value.lines, [])
	assert.equal(emptyTail.body.value.bytes, 0)
	const missingClear = await post(missingHandlers[ROUTE_PATHS.debugClear], {})
	assert.deepEqual(missingClear.body.value, { cleared: true, path: missingPath })
	assert.equal(existsSync(missingPath), false)
	const missingStats = await post(missingHandlers[ROUTE_PATHS.storageStats], {})
	assert.equal(missingStats.body.value.debug.exists, false)
	assert.equal(missingStats.body.value.debug.bytes, 0)
})

test('tailLines returns the last N lines from a large file without reading it fully', () => {
	const path = join(root, 'tail-large.jsonl')
	const lines = Array.from({ length: 5000 }, (_, i) => `{"i":${i},"pad":"${'x'.repeat(160)}"}`)
	writeFileSync(path, `${lines.join('\n')}\n`)
	const result = tailLines(path, 3)
	assert.equal(result.bytes, statSync(path).size)
	assert.deepEqual(result.lines, lines.slice(-3))
	assert.deepEqual(tailLines(join(root, 'does-not-exist'), 5).lines, [])
})

test('/embedding/test proxies a draft probe and never returns the API key', async () => {
	const secret = 'sk-route-probe-secret'
	const calls = []
	const fetchImpl = async (url, init) => {
		calls.push({ url: String(url), init })
		return new Response(JSON.stringify({ data: [{ embedding: [1, 2, 3] }] }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	}
	const { deps } = makeDeps({ fetchImpl })
	const handlers = createRouteHandlers(deps)
	const { status, body } = await post(handlers[ROUTE_PATHS.embeddingTest], {
		baseURL: 'http://127.0.0.1:8000/v1',
		model: 'draft-model',
		apiKey: secret,
		dimensions: 2,
		timeoutMs: 2000,
	})
	assert.equal(status, 200)
	assert.equal(body.ok, true)
	assert.equal(body.value.ok, true)
	assert.equal(body.value.dimension, 3)
	assert.equal(body.value.model, 'draft-model')
	assert.equal(typeof body.value.latencyMs, 'number')
	assert.equal(JSON.stringify(body).includes(secret), false)
	assert.equal(calls.length, 1)
	assert.equal(calls[0].url, 'http://127.0.0.1:8000/v1/embeddings')
	assert.equal(calls[0].init.headers.authorization, `Bearer ${secret}`)
	const sent = JSON.parse(calls[0].init.body)
	assert.equal(sent.model, 'draft-model')
	assert.deepEqual(sent.input, ['ping'])
	assert.equal(sent.dimensions, 2)

	const failingDeps = makeDeps({
		fetchImpl: async () => {
			throw new TypeError('fetch failed: ECONNREFUSED')
		},
	}).deps
	const failingHandlers = createRouteHandlers(failingDeps)
	const failed = await post(failingHandlers[ROUTE_PATHS.embeddingTest], {
		baseURL: 'http://127.0.0.1:8000/v1',
		model: 'm',
	})
	assert.equal(failed.status, 200)
	assert.equal(failed.body.ok, true)
	assert.equal(failed.body.value.ok, false)
	assert.equal(failed.body.value.error.code, 'connection-failed')

	const badJson = await post(handlers[ROUTE_PATHS.embeddingTest], {}, { raw: 'not json' })
	assert.equal(badJson.status, 400)
	assert.equal(badJson.body.ok, false)
	assert.equal(badJson.body.error.code, 'bad-request')
})

test('/update/check uses the update checker, normalizes channels, and fails open', async () => {
	let requests = []
	const checker = new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => ({ channel: 'latest', autoCheck: true, registry: '' }),
		fetchImpl: async (url) => {
			requests.push(String(url))
			return new Response(JSON.stringify({ 'dist-tags': { latest: '0.2.0', beta: '0.3.0-beta.1' } }), {
				status: 200,
			})
		},
	})
	const { deps } = makeDeps({ updateChecker: checker })
	const handlers = createRouteHandlers(deps)

	const latest = await post(handlers[ROUTE_PATHS.updateCheck], {})
	assert.equal(latest.status, 200)
	assert.equal(latest.body.ok, true)
	assert.equal(latest.body.value.currentVersion, '0.1.2')
	assert.equal(latest.body.value.channel, 'latest')
	assert.equal(latest.body.value.latestVersion, '0.2.0')
	assert.equal(latest.body.value.updateAvailable, true)
	assert.equal(typeof latest.body.value.checkedAt, 'number')
	assert.equal(
		latest.body.value.releaseUrl,
		'https://github.com/core-attention/core-attention/releases/tag/v0.2.0',
	)
	assert.equal(requests[0], 'https://registry.npmjs.org/@core-attention%2Fdsh')

	const beta = await post(handlers[ROUTE_PATHS.updateCheck], { channel: 'beta' })
	assert.equal(beta.body.value.channel, 'beta')
	assert.equal(beta.body.value.latestVersion, '0.3.0-beta.1')

	const stable = await post(handlers[ROUTE_PATHS.updateCheck], { channel: 'stable' })
	assert.equal(stable.body.value.channel, 'latest')

	const invalid = await post(handlers[ROUTE_PATHS.updateCheck], { channel: 'canary' })
	assert.equal(invalid.status, 200)
	assert.equal(invalid.body.ok, true)
	assert.equal(invalid.body.value.error.code, 'invalid-channel')

	const badType = await post(handlers[ROUTE_PATHS.updateCheck], { channel: 42 })
	assert.equal(badType.status, 400)
	assert.equal(badType.body.ok, false)
	assert.equal(badType.body.error.code, 'invalid-request')

	const noChecker = createRouteHandlers(
		makeDeps({
			version: '0.1.2',
			fetchImpl: async () =>
				new Response(JSON.stringify({ 'dist-tags': { latest: '0.2.0' } }), { status: 200 }),
		}).deps,
	)
	const fallback = await post(noChecker[ROUTE_PATHS.updateCheck], {})
	assert.equal(fallback.status, 200)
	assert.equal(fallback.body.ok, true)
	assert.equal(fallback.body.value.latestVersion, '0.2.0')
	assert.equal(fallback.body.value.updateAvailable, true)
})

test('registerHostRoutes registers all 8 POST routes via connection.fetch and fails open', async () => {
	const session = makeSession('sess-reg')
	const deps = makeDeps({ sessions: new Map([['sess-reg', session]]) }).deps
	const registered = []
	const routes = []
	const ctx = {
		get(name) {
			if (name !== 'connection') return undefined
			return {
				fetch: {
					register(route) {
						routes.push(route)
						return () => {}
					},
				},
			}
		},
		effect(callback) {
			callback()
		},
		logger: { warn() {} },
	}
	const paths = registerHostRoutes(ctx, deps)
	assert.equal(paths.length, 8)
	assert.deepEqual(paths.sort(), Object.values(ROUTE_PATHS).sort())
	assert.equal(routes.length, 8)
	for (const route of routes) {
		assert.deepEqual(route.methods, ['POST'])
		assert.equal(route.requestBody, 'buffered')
		assert.equal(typeof route.fetch, 'function')
		registered.push(route.path)
	}
	const statusRoute = routes.find((route) => route.path === ROUTE_PATHS.status)
	const res = await statusRoute.fetch(
		new Request(`http://localhost${ROUTE_PATHS.status}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		}),
	)
	assert.equal(res.status, 200)
	const parsed = await res.json()
	assert.equal(parsed.ok, true)
	assert.equal(parsed.value.version, '9.9.9')

	// Malformed body handled as a 400 envelope.
	const bad = await statusRoute.fetch(
		new Request(`http://localhost${ROUTE_PATHS.status}`, { method: 'POST', body: 'nope' }),
	)
	assert.equal(bad.status, 400)
	assert.equal((await bad.json()).error.code, 'bad-request')

	// connection unavailable: warn once, no throw, nothing registered.
	const warnings = []
	const noConnCtx = { get: () => undefined, logger: { warn() {} } }
	const none = registerHostRoutes(noConnCtx, deps)
	assert.deepEqual(none, [])
	const warnDeps = { ...deps, warn: (message) => warnings.push(message) }
	assert.deepEqual(registerHostRoutes(noConnCtx, warnDeps), [])
	assert.equal(warnings.length, 1)
	assert.ok(warnings[0].includes('connection'))

	// One failing registration does not stop the remaining routes.
	const failWarnings = []
	let successCount = 0
	const flakyCtx = {
		get: () => ({
			fetch: {
				register(route) {
					if (route.path === ROUTE_PATHS.debugClear) throw new Error('route boom')
					successCount += 1
				},
			},
		}),
		effect(callback) {
			callback()
		},
		logger: { warn() {} },
	}
	const flakyDeps = { ...deps, warn: (message) => failWarnings.push(message) }
	const okPaths = registerHostRoutes(flakyCtx, flakyDeps)
	assert.equal(okPaths.length, 7)
	assert.equal(successCount, 7)
	assert.equal(failWarnings.length, 1)
	assert.ok(failWarnings[0].includes('route boom'))

	// Handler exceptions become an internal error envelope, never an uncaught throw.
	const throwingDeps = {
		...deps,
		getSettings: () => {
			throw new Error('settings exploded')
		},
	}
	const throwingHandlers = createRouteHandlers(throwingDeps)
	const thrown = await post(throwingHandlers[ROUTE_PATHS.status], {})
	assert.equal(thrown.status, 500)
	assert.equal(thrown.body.ok, false)
	assert.equal(thrown.body.error.code, 'internal')
	assert.ok(thrown.body.error.message.includes('settings exploded'))
})
