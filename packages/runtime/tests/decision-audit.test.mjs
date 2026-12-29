/**
 * Tests for reason-coded decision audit records on the ledger, including
 * rotation and the never-throw failure path.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Ledger } from '../dist/index.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-decision-audit-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

/** Parse a JSONL file into records. */
function readJsonl(path) {
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line))
}

test('decision records append as JSONL with ts, kind, action, reason, and extra fields', () => {
	const path = join(root, 'decisions', 'ledger.jsonl')
	const ledger = new Ledger({ path })
	const before = Date.now()

	ledger.decision({
		action: 'decline',
		reason: 'gate',
		sessionId: 'session-1',
		step: 7,
		op: 'demote',
		to: 'LIGHT',
		span: [3, 9],
		fromTokens: 5000,
		accountedTokens: 4200,
		cap: 3000,
		gate: 'no-growth',
		tier: 'MID',
		detail: 'below shrink floor',
	})
	ledger.decision({ action: 'observe', reason: 'over-budget', detail: null })

	const after = Date.now()
	const records = readJsonl(path)
	assert.equal(records.length, 2)

	const [first, second] = records
	assert.equal(first.kind, 'decision')
	assert.equal(first.action, 'decline')
	assert.equal(first.reason, 'gate')
	assert.equal(typeof first.ts, 'number')
	assert.ok(first.ts >= before && first.ts <= after)
	assert.equal(first.sessionId, 'session-1')
	assert.equal(first.step, 7)
	assert.equal(first.op, 'demote')
	assert.equal(first.to, 'LIGHT')
	assert.deepEqual(first.span, [3, 9])
	assert.equal(first.fromTokens, 5000)
	assert.equal(first.accountedTokens, 4200)
	assert.equal(first.cap, 3000)
	assert.equal(first.gate, 'no-growth')
	assert.equal(first.tier, 'MID')
	assert.equal(first.detail, 'below shrink floor')

	assert.equal(second.kind, 'decision')
	assert.equal(second.action, 'observe')
	assert.equal(second.reason, 'over-budget')
	assert.equal('detail' in second, true)
	assert.equal(second.detail, null)
	assert.equal(typeof second.ts, 'number')
})

test('missing or non-string action and reason are coerced to unknown', () => {
	const path = join(root, 'normalize', 'ledger.jsonl')
	const ledger = new Ledger({ path })

	ledger.decision()
	ledger.decision({})
	ledger.decision({ action: null, reason: undefined })
	ledger.decision({ action: 'commit', reason: '' })
	ledger.decision({ action: 123, reason: 'still-a-string' })
	ledger.decision('not-an-object')

	const records = readJsonl(path)
	assert.equal(records.length, 6)
	for (const record of records.slice(0, 4)) {
		assert.equal(record.kind, 'decision')
	}
	assert.equal(records[0].action, 'unknown')
	assert.equal(records[0].reason, 'unknown')
	assert.equal(records[1].action, 'unknown')
	assert.equal(records[1].reason, 'unknown')
	assert.equal(records[2].action, 'unknown')
	assert.equal(records[2].reason, 'unknown')
	assert.equal(records[3].action, 'commit')
	assert.equal(records[3].reason, 'unknown')
	assert.equal(records[4].action, '123')
	assert.equal(records[4].reason, 'still-a-string')
	assert.equal(records[5].action, 'unknown')
	assert.equal(records[5].reason, 'unknown')
})

test('a disabled ledger ignores decisions and writes no file', () => {
	const path = join(root, 'disabled', 'ledger.jsonl')
	const ledger = new Ledger({ path, enabled: false })

	ledger.decision({ action: 'commit', reason: 'ok' })

	assert.equal(ledger.records.length, 0)
	assert.equal(ledger.summary().records, 0)
	assert.equal(existsSync(path), false)
})

test('decisions are kept in the bounded memory tail without a path', () => {
	const ledger = new Ledger({ enabled: true, path: '' })

	ledger.decision({ action: 'observe', reason: 'below-threshold', step: 1 })
	ledger.decision({ action: 'decline', reason: 'no-growth', step: 2 })

	assert.equal(ledger.records.length, 2)
	assert.equal(ledger.records[0].kind, 'decision')
	assert.deepEqual(ledger.records.map((record) => record.action), ['observe', 'decline'])
	assert.equal(ledger.records[1].reason, 'no-growth')
	assert.equal(ledger.summary().records, 2)

	for (let i = 0; i < 2100; i += 1) ledger.decision({ action: 'observe', reason: 'r', i })
	assert.ok(ledger.records.length <= 2000, `records grew to ${ledger.records.length}`)
	assert.equal(ledger.records[ledger.records.length - 1].i, 2099, 'the newest decisions are kept')
})

test('rotation keeps .1 generational files and leaves the memory tail intact', () => {
	const path = join(root, 'rotation', 'ledger.jsonl')
	const ledger = new Ledger({ path, maxBytes: 100, rotateKeep: 2 })
	assert.equal(ledger.maxBytes, 100)

	for (let i = 0; i < 5; i += 1) ledger.decision({ action: 'observe', reason: 'r', step: i })

	const sample = readJsonl(path)
	assert.equal(sample.length, 1, 'a line fits but two do not, so each append rotates')
	assert.equal(sample[0].step, 4)

	assert.equal(ledger.records.length, 5, 'memory keeps every record regardless of disk rotation')
	assert.deepEqual(ledger.records.map((record) => record.step), [0, 1, 2, 3, 4])
	assert.deepEqual(readJsonl(`${path}.1`).map((record) => record.step), [3])
	assert.deepEqual(readJsonl(`${path}.2`).map((record) => record.step), [2])
	assert.equal(existsSync(`${path}.3`), false, 'generations past rotateKeep are dropped')
})

test('a write failure disables the file path without throwing and keeps memory', () => {
	const blocker = join(root, 'blocked')
	writeFileSync(blocker, 'not a directory')
	const path = join(blocker, 'ledger.jsonl')
	const ledger = new Ledger({ path })

	assert.doesNotThrow(() => ledger.decision({ action: 'decline', reason: 'first' }))
	assert.equal(ledger.records.length, 1)
	assert.equal(ledger.records[0].reason, 'first')
	assert.equal(ledger.path, '', 'the failing path is disabled after the error')

	assert.doesNotThrow(() => ledger.decision({ action: 'commit', reason: 'second' }))
	assert.equal(ledger.records.length, 2)
	assert.equal(ledger.records[1].reason, 'second')
	assert.equal(existsSync(path), false)
})
