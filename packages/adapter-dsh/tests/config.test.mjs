/**
 * Tests for harness-free adapter helpers: config unwrapping, schema
 * descriptions, secret-free summaries, embedding probe, and update checker.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

import { resolveSettings } from '@core-attention/core'

import {
	describeField,
	requiresReloadFields,
	unwrapConfig,
	unwrapVolatile,
	volatileField,
} from '../dist/config-utils.js'
import { probeEmbedding } from '../dist/embedding-probe.js'
import { summarizeSettings } from '../dist/settings-summary.js'
import {
	UpdateChecker,
	compareVersions,
	normalizeUpdateChannel,
	readPackageVersion,
	releaseUrlFor,
} from '../dist/update-checker.js'

const servers = []

after(() => {
	for (const server of servers) server.close()
})

async function startServer(handler) {
	const requests = []
	const server = createServer((req, res) => {
		let body = ''
		req.on('data', (chunk) => (body += chunk))
		req.on('end', () => {
			requests.push({ method: req.method, url: req.url, headers: req.headers, body })
			handler({ req, res, body })
		})
	})
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
	servers.push(server)
	const { port } = server.address()
	return { baseURL: `http://127.0.0.1:${port}/v1`, port, requests }
}

// ---------------------------------------------------------------- config utils

test('unwrapConfig recursively unwraps nested volatile refs without mutating input', () => {
	const ref = (value) => ({ get: () => value })
	const nested = {
		preset: ref('tight'),
		window: { work: ref(12345), heavy: ref({ get: () => 9000 }) },
		recall: { embedding: { apiKeyEnv: ref('MY_KEY'), enabled: ref(true) } },
		list: [ref('a'), ref(2), { deep: ref(true) }],
		broken: {
			get() {
				throw new Error('boom')
			},
		},
	}
	const snapshot = JSON.stringify(nested)
	const unwrapped = unwrapConfig(nested)
	assert.deepEqual(unwrapped.preset, 'tight')
	assert.deepEqual(unwrapped.window, { work: 12345, heavy: 9000 })
	assert.deepEqual(unwrapped.recall, { embedding: { apiKeyEnv: 'MY_KEY', enabled: true } })
	assert.deepEqual(unwrapped.list, ['a', 2, { deep: true }])
	assert.equal(typeof unwrapped.broken, 'object')
	assert.equal(JSON.stringify(nested), snapshot, 'input is never mutated')
	assert.deepEqual(unwrapConfig(null), {})
	assert.deepEqual(unwrapConfig('nope'), {})
	assert.equal(unwrapVolatile(42), 42)
})

test('volatileField/describeField tolerate schemastery builds with or without helpers', () => {
	const plain = { kind: 'plain' }
	assert.equal(volatileField(plain), plain)
	assert.equal(describeField(plain, 'desc'), plain)

	const calls = []
	const helperNode = {
		volatile() {
			calls.push('volatile')
			return { ...this, volatileApplied: true }
		},
		description(text) {
			calls.push(`description:${text}`)
			return { ...this, descriptionText: text }
		},
	}
	const wrapped = volatileField(describeField(helperNode, 'hello'))
	assert.equal(wrapped.volatileApplied, true)
	assert.equal(wrapped.descriptionText, 'hello')
	assert.deepEqual(calls, ['description:hello', 'volatile'])
})

test('config-schema declares descriptions and volatile wrappers for every field', () => {
	const source = readFileSync(new URL('../src/config-schema.ts', import.meta.url), 'utf8')
	const expectedGroups = [
		'window',
		'guards',
		'offload',
		'recall',
		'embedding',
		'ledger',
		'storage',
		'debug',
		'update',
		'ui',
	]
	for (const group of expectedGroups) {
		assert.match(source, new RegExp(`\\b${group}:\\s*group\\(`), `${group} is a described group`)
	}
	const expectedFields = [
		'coreMemory',
		'heavy',
		'mid',
		'light',
		'work',
		'triggerRatio',
		'maxTransitionsPerCall',
		'growthFloorTokens',
		'minStepsBetweenTransitions',
		'maxTransitionsPerTurn',
		'minShrinkRatio',
		'minViableShadowTokens',
		'mergeFloorTokens',
		'allowHeavySelfMerge',
		'auto',
		'localFold',
		'preset',
		'observeOnly',
		'minPrefixTokens',
		'retainTailTokens',
		'stopLineTokens',
		'protectReasoningPrefix',
		'thresholdTokens',
		'errorThresholdTokens',
		'hardCharLimit',
		'lightLogFraction',
		'lightLocalCapTokens',
		'localShrinkRatio',
		'enabled',
		'topK',
		'injectTopK',
		'maxBlockTokens',
		'salienceWeight',
		'halfLifeSeqs',
		'baseURL',
		'model',
		'apiKeyEnv',
		'apiKey',
		'dimensions',
		'timeoutMs',
		'vectorWeight',
		'rrfK',
		'path',
		'maxBytes',
		'rotateKeep',
		'level',
		'events',
		'includeContent',
		'maxPreviewChars',
		'channel',
		'autoCheck',
		'registry',
		'showStatusPill',
		'settingsMode',
		'sessionScope',
		'disabledWorkspaces',
	]
	for (const field of expectedFields) {
		assert.match(
			source,
			new RegExp(`\\b${field}:\\s*(field|group)\\(`),
			`${field} uses field()/group() with a description`,
		)
	}
	assert.equal(/:\s*z\./.test(source), false, 'no schema field bypasses field()/description helper')
})

test('requiresReloadFields flags only constructor-captured keys and recall.enabled', () => {
	const base = resolveSettings({ window: { work: 1000 } }, {})
	const changedWindow = resolveSettings({ window: { work: 2000 } }, {})
	assert.deepEqual(requiresReloadFields(base, changedWindow, { window: { work: 1000 } }, { window: { work: 2000 } }), [])

	const changedModel = resolveSettings({ summarizationModel: 'x' }, {})
	const withReload = requiresReloadFields(base, changedModel, {}, { summarizationModel: 'x' })
	assert.deepEqual(withReload, ['summarizationModel'])

	assert.deepEqual(
		requiresReloadFields(base, base, { maxTokens: 1, headroomTokens: 2 }, { maxTokens: 3, headroomTokens: 2 }),
		['maxTokens'],
	)

	const recallOff = resolveSettings({ recall: { enabled: false } }, {})
	assert.deepEqual(
		requiresReloadFields(base, recallOff, { recall: { enabled: true } }, { recall: { enabled: false } }),
		['recall.enabled'],
	)

	// Order-independent object comparison in raw config fields.
	assert.deepEqual(
		requiresReloadFields(
			base,
			base,
			{ modelPolicies: { a: 1, b: 2 } },
			{ modelPolicies: { b: 2, a: 1 } },
		),
		[],
	)
})

test('summarizeSettings never leaks API keys and reports hasApiKey', () => {
	const secret = 'sk-summary-secret-123456'
	const settings = resolveSettings(
		{
			preset: 'long',
			observeOnly: true,
			recall: {
				embedding: {
					enabled: true,
					baseURL: 'http://localhost:9000/v1',
					model: 'm',
					apiKey: secret,
					apiKeyEnv: 'CUSTOM_EMBED_KEY',
				},
			},
			debug: { enabled: true, events: ['window'] },
			update: { channel: 'beta' },
			ui: { settingsMode: 'advanced' },
		},
		{},
	)
	const summary = summarizeSettings(settings, {})
	const json = JSON.stringify(summary)
	assert.equal(json.includes(secret), false)
	assert.equal(json.includes('apiKey"'), false)
	assert.equal(summary.preset, 'long')
	assert.equal(summary.observeOnly, true)
	assert.equal(summary.windowOverridden, false)
	assert.equal(summary.recall.embedding.apiKeyEnv, 'CUSTOM_EMBED_KEY')
	assert.equal(summary.recall.embedding.hasApiKey, true)
	assert.equal(summary.debug.enabled, true)
	assert.deepEqual(summary.debug.events, ['window'])
	assert.equal(summary.update.channel, 'beta')
	assert.equal(summary.ui.settingsMode, 'advanced')
	assert.deepEqual(summary.storage, { maxBytes: 0, rotateKeep: 3 })
	assert.equal(summary.convergence.lightLogFraction, 0.5)
	assert.equal(summary.convergence.lightLocalCapTokens, 8192)
	assert.equal(summary.convergence.localShrinkRatio, 0.85)

	const keyless = resolveSettings({}, {})
	const keylessSummary = summarizeSettings(keyless, {})
	assert.equal(keylessSummary.recall.embedding.hasApiKey, false)

	const envKey = resolveSettings({ recall: { embedding: { apiKeyEnv: 'MY_EMBED' } } }, {})
	assert.equal(summarizeSettings(envKey, { MY_EMBED: 'from-env-secret' }).recall.embedding.hasApiKey, true)
	assert.equal(JSON.stringify(summarizeSettings(envKey, { MY_EMBED: 'from-env-secret' })).includes('from-env-secret'), false)
})

// ---------------------------------------------------------------- embedding probe

test('probeEmbedding posts input ping, returns latency/dimension/model, and honours draft precedence', async () => {
	const secret = 'sk-probe-secret-abc'
	const { baseURL, requests } = await startServer(({ res }) => {
		res.writeHead(200, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }], model: 'server-model' }))
	})
	const saved = resolveSettings(
		{
			recall: {
				embedding: {
					enabled: true,
					baseURL: 'http://127.0.0.1:1/v1',
					model: 'saved-model',
					apiKeyEnv: 'SAVED_EMBED_KEY',
					dimensions: 4,
					timeoutMs: 3000,
				},
			},
		},
		{},
	).recall.embedding

	const result = await probeEmbedding(
		{ baseURL, model: '  draft-model  ', apiKey: secret, dimensions: 8 },
		saved,
		{ SAVED_EMBED_KEY: 'saved-key' },
	)
	assert.equal(result.ok, true)
	assert.equal(typeof result.latencyMs, 'number')
	assert.ok(result.latencyMs >= 0)
	assert.equal(result.dimension, 3)
	assert.equal(result.model, 'server-model')
	assert.equal(JSON.stringify(result).includes(secret), false)

	assert.equal(requests.length, 1)
	assert.equal(requests[0].url, '/v1/embeddings')
	assert.equal(requests[0].headers.authorization, `Bearer ${secret}`)
	const body = JSON.parse(requests[0].body)
	assert.equal(body.model, 'draft-model')
	assert.deepEqual(body.input, ['ping'])
	assert.equal(body.dimensions, 8)

	// Fallback to saved baseURL/model/apiKeyEnv when draft omits them.
	const fallback = await probeEmbedding({ baseURL }, saved, { SAVED_EMBED_KEY: 'saved-key' })
	assert.equal(fallback.ok, true)
	assert.equal(requests[1].headers.authorization, 'Bearer saved-key')
	assert.equal(JSON.parse(requests[1].body).model, 'saved-model')
	assert.equal(JSON.parse(requests[1].body).dimensions, 4)

	// saved.request.embedding is used when draft is empty.
	const savedResult = await probeEmbedding(
		{},
		{ ...saved, baseURL, model: 'saved-model' },
		{ SAVED_EMBED_KEY: 'saved-key' },
	)
	assert.equal(savedResult.ok, true)

	// A server echoing the API key back in `model` is still redacted.
	const echoServer = await startServer(({ res }) => {
		res.writeHead(200, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ data: [{ embedding: [0.1] }], model: `echo ${secret}` }))
	})
	const echoed = await probeEmbedding({ baseURL: echoServer.baseURL, model: 'm', apiKey: secret }, saved, {})
	assert.equal(echoed.ok, true)
	assert.equal(JSON.stringify(echoed).includes(secret), false)
})

test('probeEmbedding classifies errors and never echoes the API key', async () => {
	const secret = 'sk-error-secret-xyz'
	const saved = resolveSettings({}, {}).recall.embedding

	const unauthorized = await startServer(({ req, res }) => {
		res.writeHead(401, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ error: `bad auth ${req.headers.authorization}` }))
	})
	const authResult = await probeEmbedding(
		{ baseURL: unauthorized.baseURL, model: 'm', apiKey: secret },
		saved,
		{},
	)
	assert.equal(authResult.ok, false)
	assert.equal(authResult.error.code, 'unauthorized')
	assert.equal(JSON.stringify(authResult).includes(secret), false)

	const notFound = await startServer(({ res }) => {
		res.writeHead(404, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ error: 'model not found' }))
	})
	assert.equal(
		(await probeEmbedding({ baseURL: notFound.baseURL, model: 'm' }, saved, {})).error.code,
		'model-not-found',
	)

	const serverError = await startServer(({ res }) => {
		res.writeHead(500, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ error: `boom ${secret}` }))
	})
	const httpResult = await probeEmbedding(
		{ baseURL: serverError.baseURL, model: 'm', apiKey: secret },
		saved,
		{},
	)
	assert.equal(httpResult.ok, false)
	assert.equal(httpResult.error.code, 'http-error')
	assert.equal(JSON.stringify(httpResult).includes(secret), false)

	const malformed = await startServer(({ res }) => {
		res.writeHead(200, { 'content-type': 'application/json' })
		res.end('not json')
	})
	assert.equal(
		(await probeEmbedding({ baseURL: malformed.baseURL, model: 'm' }, saved, {})).error.code,
		'malformed-response',
	)

	const missingData = await startServer(({ res }) => {
		res.writeHead(200, { 'content-type': 'application/json' })
		res.end(JSON.stringify({ data: [] }))
	})
	assert.equal(
		(await probeEmbedding({ baseURL: missingData.baseURL, model: 'm' }, saved, {})).error.code,
		'malformed-response',
	)

	const invalidUrl = await probeEmbedding({ baseURL: 'ftp://example.com/v1', model: 'm' }, saved, {})
	assert.equal(invalidUrl.error.code, 'invalid-url')
	const missingModel = await probeEmbedding({ baseURL: unauthorized.baseURL }, saved, {})
	assert.equal(missingModel.error.code, 'invalid-request')

	// Connection failure: listen then close to obtain a definitely closed port.
	const closed = await startServer(({ res }) => res.end())
	await new Promise((resolve) => servers.pop().close(resolve))
	const connection = await probeEmbedding({ baseURL: closed.baseURL, model: 'm' }, saved, {})
	assert.equal(connection.error.code, 'connection-failed')

	// Timeout: server delays beyond timeoutMs (capped at 10s).
	const slow = await startServer(({ res }) => {
		setTimeout(() => {
			res.writeHead(200, { 'content-type': 'application/json' })
			res.end(JSON.stringify({ data: [{ embedding: [1] }] }))
		}, 200)
	})
	const timedOut = await probeEmbedding(
		{ baseURL: slow.baseURL, model: 'm', timeoutMs: 30 },
		saved,
		{},
	)
	assert.equal(timedOut.ok, false)
	assert.equal(timedOut.error.code, 'timeout')
})

// ---------------------------------------------------------------- update checker

test('compareVersions handles semver ordering and prerelease tags', () => {
	assert.equal(compareVersions('0.1.3', '0.1.2'), 1)
	assert.equal(compareVersions('0.2.0', '0.1.9'), 1)
	assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
	assert.equal(compareVersions('v1.2.3', '1.2.3'), 0)
	assert.equal(compareVersions('0.2.0-beta.1', '0.2.0'), -1)
	assert.equal(compareVersions('0.2.0', '0.2.0-beta.1'), 1)
	assert.equal(compareVersions('0.2.0-beta.2', '0.2.0-beta.1'), 1)
	assert.equal(compareVersions('0.2.0-alpha', '0.2.0-beta'), -1)
	assert.equal(compareVersions('0.2.0-beta.1', '0.2.0-beta.1'), 0)
	assert.equal(normalizeUpdateChannel('stable'), 'latest')
	assert.equal(normalizeUpdateChannel('LATEST'), 'latest')
	assert.equal(normalizeUpdateChannel('beta'), 'beta')
	assert.equal(normalizeUpdateChannel('nightly'), null)
	assert.equal(
		releaseUrlFor('v0.2.0'),
		'https://github.com/core-attention/core-attention/releases/tag/v0.2.0',
	)
	assert.equal(typeof readPackageVersion(), 'string')
})

test('UpdateChecker queries registry channels, caches success/failure, and compares versions', async () => {
	let requests = []
	const fetchImpl = async (url, init) => {
		requests.push({ url: String(url), init })
		return new Response(
			JSON.stringify({ 'dist-tags': { latest: '0.2.0', beta: '0.3.0-beta.1' } }),
			{ status: 200, headers: { 'content-type': 'application/json' } },
		)
	}
	let now = 1000
	let config = { channel: 'latest', autoCheck: true, registry: '' }
	const checker = new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl,
		now: () => now,
	})

	const first = await checker.check({})
	assert.equal(first.currentVersion, '0.1.2')
	assert.equal(first.channel, 'latest')
	assert.equal(first.latestVersion, '0.2.0')
	assert.equal(first.updateAvailable, true)
	assert.equal(first.checkedAt, 1000)
	assert.equal(first.releaseUrl, 'https://github.com/core-attention/core-attention/releases/tag/v0.2.0')
	assert.equal(requests[0].url, 'https://registry.npmjs.org/@core-attention%2Fdsh')
	assert.equal(requests[0].init.headers.accept, 'application/json')

	// Cached for 24h.
	const cached = await checker.check({})
	assert.equal(cached.latestVersion, '0.2.0')
	assert.equal(requests.length, 1)
	now += 24 * 60 * 60 * 1000 + 1
	await checker.check({})
	assert.equal(requests.length, 2)

	// Beta channel + custom registry (trailing slash stripped), stable normalized to latest.
	requests = []
	const beta = await checker.check({ channel: 'beta', registry: 'https://registry.example.com/' })
	assert.equal(beta.channel, 'beta')
	assert.equal(beta.latestVersion, '0.3.0-beta.1')
	assert.equal(requests[0].url, 'https://registry.example.com/@core-attention%2Fdsh')
	const stable = await checker.check({ channel: 'stable', registry: 'https://registry.example.com' })
	assert.equal(stable.channel, 'latest')
	assert.equal(stable.latestVersion, '0.2.0')

	const invalidChannel = await checker.check({ channel: 'canary' })
	assert.equal(invalidChannel.error.code, 'invalid-channel')
	const invalidRegistry = await checker.check({ registry: 'ftp://bad' })
	assert.equal(invalidRegistry.error.code, 'invalid-registry')

	// Manual force bypasses the cache.
	const beforeForce = requests.length
	await checker.check({ force: true, channel: 'latest', registry: 'https://registry.example.com' })
	assert.equal(requests.length, beforeForce + 1)

	// Failure backoff: cached for 30s only.
	let failingCount = 0
	const failingChecker = new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => {
			failingCount += 1
			throw new TypeError('fetch failed: ECONNREFUSED')
		},
		now: () => now,
	})
	const failed = await failingChecker.check({})
	assert.equal(failed.latestVersion, null)
	assert.equal(failed.updateAvailable, null)
	assert.equal(failed.error.code, 'connection-failed')
	const failedCached = await failingChecker.check({})
	assert.equal(failedCached.error.code, 'connection-failed')
	assert.equal(failingCount, 1)
	now += 31 * 1000
	await failingChecker.check({})
	assert.equal(failingCount, 2)

	// HTTP error, malformed JSON, missing tag, timeout.
	const statusChecker = await new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => new Response('nope', { status: 502 }),
	}).check({})
	assert.equal(statusChecker.error.code, 'http-error')

	const malformedChecker = await new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => new Response('not json', { status: 200 }),
	}).check({})
	assert.equal(malformedChecker.error.code, 'malformed-response')

	const missingTag = await new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => new Response(JSON.stringify({ 'dist-tags': {} }), { status: 200 }),
	}).check({})
	assert.equal(missingTag.error.code, 'missing-tag')

	const badTag = await new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => new Response(JSON.stringify({ 'dist-tags': { latest: 'not-a-version' } }), { status: 200 }),
	}).check({})
	assert.equal(badTag.error.code, 'malformed-response')

	const timeoutChecker = await new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => {
			const error = new Error('The operation was aborted due to timeout')
			error.name = 'TimeoutError'
			throw error
		},
	}).check({})
	assert.equal(timeoutChecker.error.code, 'timeout')

	// Newer current version => no update available.
	const upToDate = await new UpdateChecker({
		currentVersion: '0.2.0',
		getConfig: () => config,
		fetchImpl,
	}).check({})
	assert.equal(upToDate.updateAvailable, false)
})

test('UpdateChecker auto-check scheduling respects autoCheck, random initial delay, and 24h cadence', async () => {
	let scheduled = []
	let cleared = []
	let unrefCalls = 0
	let fetchCount = 0
	let config = { channel: 'latest', autoCheck: true, registry: '' }
	const checker = new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => config,
		fetchImpl: async () => {
			fetchCount += 1
			return new Response(JSON.stringify({ 'dist-tags': { latest: '0.2.0' } }), { status: 200 })
		},
		random: () => 0,
		setTimeoutImpl: (fn, ms) => {
			const handle = { fn, ms, unref: () => (unrefCalls += 1) }
			scheduled.push(handle)
			return handle
		},
		clearTimeoutImpl: (handle) => {
			cleared.push(handle)
		},
	})

	assert.equal(checker.autoCheckEnabled(), true)
	checker.syncAutoCheck()
	assert.equal(scheduled.length, 1)
	assert.equal(scheduled[0].ms, 30 * 1000)
	assert.equal(unrefCalls, 1)

	// Fire the initial delayed check; it performs one query and schedules the next 24h+ step.
	scheduled[0].fn()
	await new Promise((resolve) => setTimeout(resolve, 20))
	assert.equal(fetchCount, 1)
	assert.equal(scheduled.length, 2)
	assert.ok(scheduled[1].ms >= 24 * 60 * 60 * 1000)
	assert.ok(scheduled[1].ms <= 25 * 60 * 60 * 1000)

	// Disabling autoCheck stops the pending timer.
	config = { ...config, autoCheck: false }
	checker.syncAutoCheck()
	assert.equal(cleared.length, 1)
	checker.syncAutoCheck()
	assert.equal(scheduled.length, 2, 'no new schedule while disabled')

	// Re-enabling resumes; dispose clears the timer.
	config = { ...config, autoCheck: true }
	checker.syncAutoCheck()
	assert.equal(scheduled.length, 3)
	checker.dispose()
	assert.ok(cleared.length >= 2)

	// autoCheck=false from the start never schedules.
	const disabled = new UpdateChecker({
		currentVersion: '0.1.2',
		getConfig: () => ({ channel: 'latest', autoCheck: false, registry: '' }),
		setTimeoutImpl: () => {
			throw new Error('should not schedule')
		},
	})
	disabled.syncAutoCheck()
	disabled.dispose()
})
