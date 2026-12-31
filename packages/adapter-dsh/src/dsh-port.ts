/**
 * Translates DeepSeek Harness session objects into the canonical
 * `HarnessHostPort` SPI contract.
 *
 * @module @core-attention/dsh/dsh-port
 */

import { isOffloadText, tierOfText } from '@core-attention/core'
import type {
	ClassifiedNode,
	HarnessHostPort,
	SpanCommitRequest,
	SpanCommitResult,
} from '@core-attention/core'
import {
	compactCheckpointSource,
	isCompactCheckpointSource,
	toolPairingBalancedAfter,
	toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { appendInjectedUserMessage, DshSessionLogPort, hasProtectedReasoningBlocks, messageText } from './dsh-log-port.js'
import type { DshEvent, DshMessage, DshSession } from './dsh-log-port.js'

export { DshSessionLogPort, hasProtectedReasoningBlocks, messageText }
export type { DshEvent, DshMessage, DshSession }

/** Classify a DSH session's active surface into pyramid nodes priced by `tokenMeter`. */
export function classifyDshSurface(
	session: DshSession,
	measure: (session: DshSession) => { nodes?: Array<{ seq: number; tokens: number }> },
): ClassifiedNode[] {
	const surfaceNodes = session.surface.nodes
	const measurement = measure(session)
	const priced = measurement.nodes ?? []
	const nodes: ClassifiedNode[] = []

	for (let i = 0; i < surfaceNodes.length; i += 1) {
		const seq = surfaceNodes[i]
		const tokens = priced[i]?.seq === seq ? priced[i].tokens : 0
		const event = session.eventAt(seq)
		if (!event) {
			nodes.push({ seq, tokens, kind: 'work', tier: null, type: null })
			continue
		}
		if (event.type === 'system/message') {
			nodes.push({ seq, tokens, kind: 'system', tier: null, type: event.type })
			continue
		}
		const message = session.deriveEventMessage(event)
		const hasProtectedReasoning = hasProtectedReasoningBlocks(message)
		if (message) {
			const text = messageText(message)
			if (isOffloadText(text)) {
				nodes.push({ seq, tokens, kind: 'work', tier: null, type: 'offload', hasProtectedReasoning })
				continue
			}
			if (message.source !== undefined && message.source !== null && isCompactCheckpointSource(message.source)) {
				nodes.push({
					seq,
					tokens,
					kind: 'tier',
					tier: tierOfText(text) ?? 'LIGHT',
					type: event.type,
					hasProtectedReasoning,
				})
				continue
			}
		}
		nodes.push({ seq, tokens, kind: 'work', tier: null, type: event.type, hasProtectedReasoning })
	}

	return nodes
}

export interface CreateDshHostPortOptions {
	session: DshSession
	measure: (session: DshSession) => { nodes?: Array<{ seq: number; tokens: number }> }
	pruneSession?: (session: DshSession) => void
	commitSpan: (request: SpanCommitRequest, signal?: AbortSignal) => Promise<SpanCommitResult>
	warn?: (message: string, error?: unknown) => void
}

/** Build a `HarnessHostPort` binding one DSH session to `AttentionOrchestrator`. */
export function createDshHostPort(options: CreateDshHostPortOptions): HarnessHostPort {
	const { session, measure, pruneSession, commitSpan, warn } = options
	const log = new DshSessionLogPort(session)
	return {
		sessionId: log.id,
		origin: session.header?.origin,
		cwd: session.header?.cwd,
		log,
		classifySurface: () => classifyDshSurface(session, measure),
		isBalancedBefore: (seq: number) => toolPairingBalancedBefore(session, seq),
		isBalancedAfter: (seq: number) => toolPairingBalancedAfter(session, seq),
		pruneToolResults: pruneSession ? () => pruneSession(session) : undefined,
		injectRecallBlock: (text: string) => {
			appendInjectedUserMessage(
				session,
				createUserMessage({
					content: [{ type: 'text', text }],
					source: compactCheckpointSource('core-attention-recall'),
				}),
			)
		},
		commitSpan,
		warn,
	}
}
