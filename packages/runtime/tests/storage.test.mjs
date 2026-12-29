/**
 * Tests for the bounded append-only JSONL store.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_ROTATE_KEEP, JsonlStore } from '../dist/index.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-storage-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

/** Read a JSONL file as non-empty lines. */
function lines(path) {
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter((line) => line.length > 0)
}

/** Parse a JSONL file into records. */
function readJsonl(path) {
	return lines(path).map((line) => JSON.parse(line))
}

// ----------------------------------------------------------------- append

test('appends JSON lines and parses them back', () => {
	const path = join(root, 'append', 'ledger.jsonl')
	const store = new JsonlStore({ path })
	assert.equal(store.enabled, true)
	assert.equal(store.append({ kind: 'a', n: 1 }), true)
	assert.equal(store.append({ kind: 'b', nested: { ok: true } }), true)
	assert.equal(store.append({ kind: 'c' }), true)
	assert.deepEqual(readJsonl(path), [{ kind: 'a', n: 1 }, { kind: 'b', nested: { ok: true } }, { kind: 'c' }])
	assert.equal(store.bytes(), statSync(path).size)
})

test('a disabled store returns false and writes nothing', () => {
	const store = new JsonlStore({ path: '' })
	assert.equal(store.enabled, false)
	assert.equal(store.append({ x: 1 }), false)
	assert.equal(store.bytes(), 0)
	assert.equal(existsSync(''), false)
})

test('a non-string path is treated as memory-only', () => {
	for (const path of [null, undefined, 42, {}]) {
		const store = new JsonlStore({ path })
		assert.equal(store.enabled, false)
		assert.equal(store.append({ x: 1 }), false)
	}
})

// ------------------------------------------------------- dirs and permissions

test('creates nested parent directories and a 0600 file on POSIX', () => {
	const path = join(root, 'nested', 'deep', 'ledger.jsonl')
	const store = new JsonlStore({ path })
	assert.equal(store.append({ ok: true }), true)
	assert.ok(existsSync(path), 'the file was created')
	assert.deepEqual(readJsonl(path), [{ ok: true }])
	if (process.platform !== 'win32') {
		assert.equal(statSync(path).mode & 0o777, 0o600)
	}
})

// ----------------------------------------------------------------- rotation

test('rotation at maxBytes moves old lines to .1/.2 and drops generations past rotateKeep', () => {
	const path = join(root, 'rotation', 'ledger.jsonl')
	const store = new JsonlStore({ path, maxBytes: 100, rotateKeep: 2 })
	const pad = 'x'.repeat(40)
	const lineBytes = Buffer.byteLength(`${JSON.stringify({ i: 0, pad })}\n`, 'utf8')
	assert.ok(lineBytes <= 100 && lineBytes * 2 > 100, `test line must rotate at maxBytes: ${lineBytes}`)

	for (let i = 0; i < 4; i += 1) store.append({ i, pad })

	assert.equal(DEFAULT_ROTATE_KEEP, 3)
	assert.equal(existsSync(`${path}.3`), false, 'generations past rotateKeep are deleted')
	assert.deepEqual(readJsonl(path), [{ i: 3, pad }], 'the newest line stays in the active file')
	assert.deepEqual(readJsonl(`${path}.1`), [{ i: 2, pad }])
	assert.deepEqual(readJsonl(`${path}.2`), [{ i: 1, pad }])
	assert.ok(!readJsonl(`${path}.2`).some((record) => record.i === 0), 'the oldest line fell off')
})

test('rotateKeep 0 deletes the rotated file immediately', () => {
	const path = join(root, 'keep-zero', 'ledger.jsonl')
	const store = new JsonlStore({ path, maxBytes: 100, rotateKeep: 0 })
	const pad = 'x'.repeat(40)
	store.append({ i: 0, pad })
	store.append({ i: 1, pad })

	assert.equal(existsSync(`${path}.1`), false)
	assert.deepEqual(readJsonl(path), [{ i: 1, pad }])
})

test('maxBytes 0 means unlimited and never rotates', () => {
	const path = join(root, 'unlimited', 'ledger.jsonl')
	const store = new JsonlStore({ path, maxBytes: 0, rotateKeep: 1 })
	const pad = 'y'.repeat(500)
	for (let i = 0; i < 20; i += 1) store.append({ i, pad })

	assert.equal(existsSync(`${path}.1`), false)
	assert.equal(lines(path).length, 20)
	assert.ok(store.bytes() > 10_000)
})

test('an oversized line is still written, rotating the previous file first', () => {
	const path = join(root, 'oversized', 'ledger.jsonl')
	const store = new JsonlStore({ path, maxBytes: 40, rotateKeep: 1 })
	const huge = { blob: 'z'.repeat(200) }

	assert.equal(store.append(huge), true)
	assert.deepEqual(readJsonl(path), [huge], 'one oversized record on an empty store is kept')
	assert.ok(store.bytes() > 40)
	assert.equal(existsSync(`${path}.1`), false, 'nothing to rotate when the store was empty')

	const next = { blob: 'w'.repeat(200) }
	assert.equal(store.append(next), true)
	assert.deepEqual(readJsonl(path), [next], 'the new oversized record is the active file')
	assert.deepEqual(readJsonl(`${path}.1`), [huge], 'the previous file was rotated first')
})

// ------------------------------------------------------------- validation

test('rejects invalid size and retention options', () => {
	assert.throws(() => new JsonlStore({ maxBytes: -1 }), RangeError)
	assert.throws(() => new JsonlStore({ maxBytes: Number.NaN }), RangeError)
	assert.throws(() => new JsonlStore({ maxBytes: Number.POSITIVE_INFINITY }), RangeError)
	assert.throws(() => new JsonlStore({ rotateKeep: -1 }), RangeError)
	assert.throws(() => new JsonlStore({ rotateKeep: 1.5 }), RangeError)
	assert.throws(() => new JsonlStore({ rotateKeep: Number.POSITIVE_INFINITY }), RangeError)
})
