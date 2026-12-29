import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { DshSessionLogPort, hasProtectedReasoningBlocks, messageText } from '../dist/dsh-log-port.js'

describe('@core-attention/dsh log translation', () => {
	it('maps DSH session events into CanonicalEvent via DshSessionLogPort', () => {
		const events = [
			{ type: 'user/message', data: { content: [{ type: 'text', text: 'check latency 850ms' }] } },
			{ type: 'tool/call', data: { name: 'update_core_memory', arguments: '{"content":"UTC only"}' } },
			{
				type: 'tool/result',
				data: {
					name: 'bash',
					isError: true,
					message: { content: [{ type: 'text', text: 'E-2041 failed' }], source: { callId: 'c1' } },
				},
			},
		]
		const fakeSession = {
			id: 'sess-1',
			seq: events.length,
			surface: { nodes: [0, 2] },
			eventAt(seq) {
				return events[seq] ?? null
			},
			deriveEventMessage(ev) {
				if (ev.type === 'user/message') return { content: ev.data.content }
				if (ev.type === 'tool/result') return ev.data.message
				return null
			},
			append() {},
		}

		const port = new DshSessionLogPort(fakeSession)
		assert.equal(port.id, 'sess-1')
		assert.equal(port.length, 3)

		assert.equal(port.eventAt(0)?.kind, 'user/message')
		assert.equal(port.eventAt(0)?.text, 'check latency 850ms')
		assert.equal(port.eventAt(1)?.kind, 'tool/call')
		assert.equal(port.eventAt(1)?.name, 'update_core_memory')
		assert.equal(port.eventAt(2)?.isError, true)
		assert.equal(port.eventAt(2)?.callId, 'c1')
		assert.equal(messageText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
	})

	it('resolves tool/result name via sourceEventSeqs when event.data.name is omitted (DSH 0.3.0 shape)', () => {
		const events = [
			{ type: 'tool/call', data: { name: 'read_history', arguments: '{"seq":27}' } },
			{
				type: 'tool/result',
				sourceEventSeqs: [0],
				data: {
					message: { content: [{ type: 'text', text: 'full verbatim log' }], source: { callId: 'c2' } },
				},
			},
		]
		const fakeSession = {
			id: 'sess-2',
			seq: events.length,
			surface: { nodes: [1] },
			eventAt(seq) {
				return events[seq] ?? null
			},
			deriveEventMessage(ev) {
				return ev.data?.message ?? null
			},
			append() {},
		}
		const port = new DshSessionLogPort(fakeSession)
		assert.equal(port.eventAt(1)?.name, 'read_history')
	})

	it('detects signed/encrypted reasoning blocks without false positives on plain reasoning', () => {
		assert.equal(hasProtectedReasoningBlocks({ content: [{ type: 'thinking', thinking: 'plain thought' }] }), false)
		assert.equal(
			hasProtectedReasoningBlocks({ content: [{ type: 'thinking', thinking: 'signed', signature: 'sig-abc' }] }),
			true,
		)
		assert.equal(hasProtectedReasoningBlocks({ content: [{ type: 'redacted_thinking', data: 'enc' }] }), true)
		assert.equal(
			hasProtectedReasoningBlocks({ content: [{ type: 'reasoning', encrypted_content: 'ciphertext' }] }),
			true,
		)
	})
})
