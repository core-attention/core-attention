/**
 * Tests for the opt-in DebugLog JSONL recorder: zero-I/O when disabled,
 * rotation, event/level filtering, redaction/preview, and fail-open writes.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DebugLog, redactSecrets, resolveDebugLogPath } from '../dist/index.js'

const root = mkdtempSync(join(tmpdir(), 'core-attention-debug-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

function readJsonl(path) {
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line))
}

function baseSettings(path, overrides = {}) {
	return {
		enabled: true,
		level: 'summary',
		events: ['window', 'decision', 'transition', 'offload', 'recall', 'embedding', 'tools', 'errors', 'config'],
		includeContent: false,
		maxPreviewChars: 200,
		path,
		maxBytes: 8388608,
		rotateKeep: 2,
		...overrides,
	}
}

test('disabled debug log performs zero file I/O and resolves default paths', () => {
	const path = join(root, 'disabled', 'debug.jsonl')
	const warnings = []
	const log = new DebugLog({
		getSettings: () => baseSettings(path, { enabled: false }),
		warn: (message) => warnings.push(message),
	})
	assert.equal(log.enabled(), false)
	assert.equal(log.verbose(), false)
	log.record('window', { total: 100 })
	assert.equal(existsSync(path), false, 'no file is created while disabled')
	assert.deepEqual(warnings, [])

	assert.equal(
		resolveDebugLogPath('', { DSH_HOME: '/tmp/custom-dsh' }),
		join('/tmp/custom-dsh', 'storages', 'core-attention', 'debug.jsonl'),
	)
	assert.equal(resolveDebugLogPath('/tmp/custom.jsonl', { DSH_HOME: '/tmp/custom-dsh' }), '/tmp/custom.jsonl')
	const fallback = resolveDebugLogPath('', {})
	assert.ok(fallback.endsWith(join('.dsh', 'storages', 'core-attention', 'debug.jsonl')))
	assert.equal(log.path(), path)
})

test('records JSONL with v/ts/kind/sessionId and filters events and verbose level', () => {
	const path = join(root, 'records', 'debug.jsonl')
	let settings = baseSettings(path)
	const log = new DebugLog({ getSettings: () => settings, env: {} })

	log.record('window', { total: 10, cap: 90 }, { sessionId: 'sess-1' })
	log.record('tool', { name: 'search_history', ok: true, durationMs: 3 }, { sessionId: 'sess-1' })
	log.record('error', { scope: 'warn', message: 'boom' }, { sessionId: 'sess-2' })
	log.record('decision', { action: 'decline', reason: 'no-growth' }, { level: 'verbose', sessionId: 'sess-1' })
	// session is allowed under the default config category.
	log.record('session', { event: 'discovered' }, { sessionId: 'sess-1' })

	let records = readJsonl(path)
	assert.equal(records.length, 4, 'verbose record is skipped in summary mode')
	for (const record of records) {
		assert.equal(record.v, 1)
		assert.equal(typeof record.ts, 'number')
		assert.equal(typeof record.kind, 'string')
	}
	assert.equal(records[0].kind, 'window')
	assert.equal(records[0].sessionId, 'sess-1')
	assert.equal(records[0].total, 10)
	assert.equal(records[1].kind, 'tool')
	assert.equal(records[2].kind, 'error')
	assert.equal(records[3].kind, 'session')

	// Verbose mode adds verbose-level records.
	settings = baseSettings(path, { level: 'verbose' })
	log.record('decision', { action: 'decline', reason: 'no-growth' }, { level: 'verbose', sessionId: 'sess-1' })
	records = readJsonl(path)
	assert.equal(records.length, 5)
	assert.equal(records[4].action, 'decline')

	// Event filter drops unlisted categories; config enables session lifecycle too.
	const filteredPath = join(root, 'filtered', 'debug.jsonl')
	const filtered = new DebugLog({
		getSettings: () => baseSettings(filteredPath, { events: ['window'] }),
		env: {},
	})
	filtered.record('window', { total: 1 })
	filtered.record('decision', { action: 'decline' })
	filtered.record('session', { event: 'discovered' })
	assert.deepEqual(readJsonl(filteredPath).map((r) => r.kind), ['window'])

	const sessionOnly = new DebugLog({
		getSettings: () => baseSettings(join(root, 'session-only', 'debug.jsonl'), { events: ['session'] }),
		env: {},
	})
	sessionOnly.record('session', { event: 'frozen' })
	assert.deepEqual(
		readJsonl(join(root, 'session-only', 'debug.jsonl')).map((r) => r.kind),
		['session'],
	)
	log.close()
})

test('rotates at maxBytes and keeps rotateKeep generations', () => {
	const path = join(root, 'rotation', 'debug.jsonl')
	const log = new DebugLog({
		getSettings: () => baseSettings(path, { maxBytes: 140, rotateKeep: 1 }),
		env: {},
	})
	for (let i = 0; i < 8; i += 1) {
		log.record('window', { total: i, pad: 'x'.repeat(30) })
	}
	assert.equal(existsSync(path), true)
	assert.equal(existsSync(`${path}.1`), true)
	assert.equal(existsSync(`${path}.2`), false)
	const active = readJsonl(path)
	assert.equal(active.length, 1)
	assert.equal(active[0].total, 7)
	log.close()
})

test('redacts known secrets and credential patterns, and previews honour includeContent/maxPreviewChars', () => {
	const path = join(root, 'redaction', 'debug.jsonl')
	const secret = 'sk-super-secret-value-12345'
	const settings = baseSettings(path, {
		includeContent: true,
		maxPreviewChars: 24,
		events: ['decision', 'recall'],
	})
	const log = new DebugLog({
		getSettings: () => settings,
		getSecrets: () => [secret, 'env-secret-999'],
		env: {},
	})
	log.record('decision', {
		detail: `Authorization: Bearer header-token-123 apiKey=${secret} token: tok_abc env-secret-999`,
		nested: { api_key: 'other-secret' },
	})
	const raw = readFileSync(path, 'utf8')
	assert.equal(raw.includes(secret), false)
	assert.equal(raw.includes('header-token-123'), false)
	assert.equal(raw.includes('env-secret-999'), false)
	assert.equal(raw.includes('other-secret'), false)
	assert.ok(raw.includes('[REDACTED]'))
	const record = JSON.parse(raw.trim())
	assert.ok(record.detail.includes('[REDACTED]'))
	assert.equal(record.nested.api_key, '[REDACTED]')

	const previewText = `prefix ${secret} ${'y'.repeat(100)}`
	const preview = log.preview(previewText)
	assert.equal(typeof preview, 'string')
	assert.equal(preview.length, 24)
	assert.equal(preview.includes(secret), false)

	assert.equal(log.preview(''), undefined)
	settings.includeContent = false
	assert.equal(log.preview(previewText), undefined)
	settings.includeContent = true
	settings.maxPreviewChars = 0
	assert.equal(log.preview(previewText), undefined)

	assert.equal(redactSecrets('Bearer abc123 token=xyz sk-12345678abcd', [secret]).includes('abc123'), false)
	log.close()
})

test('write failure disables the sink without throwing and warns once', () => {
	const blocker = join(root, 'blocker')
	writeFileSync(blocker, 'not a directory')
	const path = join(blocker, 'debug.jsonl')
	const warnings = []
	const log = new DebugLog({
		getSettings: () => baseSettings(path),
		warn: (message, error) => warnings.push({ message, error }),
		env: {},
	})
	assert.doesNotThrow(() => log.record('window', { total: 1 }))
	assert.doesNotThrow(() => log.record('window', { total: 2 }))
	assert.equal(warnings.length, 1, 'warning is emitted once')
	assert.ok(warnings[0].message.includes('debug'))
	assert.equal(existsSync(path), false)
	log.close()
})
