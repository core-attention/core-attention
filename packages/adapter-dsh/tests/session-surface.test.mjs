/**
 * DSH 0.4 session-surface compatibility tests for the adapter's injected
 * recall message append helper (pure, no host DSH packages required).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { appendInjectedUserMessage } from '../dist/dsh-log-port.js'

test('appendInjectedUserMessage adds the DSH 0.4 surfaceOp marker', () => {
	const calls = []
	const session = {
		id: 'sess-surface',
		seq: 3,
		surface: { nodes: [] },
		eventAt: () => null,
		deriveEventMessage: () => null,
		append(type, payload, options) {
			calls.push({ type, payload, options })
		},
	}
	const message = { role: 'user', content: [{ type: 'text', text: '[RECALLED CONTEXT]' }], source: { kind: 'user' } }

	appendInjectedUserMessage(session, message)

	assert.deepEqual(calls, [{ type: 'user/message', payload: message, options: { surfaceOp: 'append' } }])
})
