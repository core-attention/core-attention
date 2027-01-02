/**
 * Translates DeepSeek Harness session objects into the canonical
 * `HarnessHostPort` SPI contract.
 *
 * @module @core-attention/dsh/dsh-port
 */

import type { HarnessHostPort, ModelWindowInfo, SpanCommitRequest, SpanCommitResult } from '@core-attention/core'
import {
	compactCheckpointSource,
	toolPairingBalancedAfter,
	toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
	appendInjectedUserMessage,
	classifyDshSurface,
	DshSessionLogPort,
	hasProtectedReasoningBlocks,
	messageText,
} from './dsh-log-port.js'
import type { DshEvent, DshMessage, DshSession } from './dsh-log-port.js'

export { classifyDshSurface, DshSessionLogPort, hasProtectedReasoningBlocks, messageText }
export type { DshEvent, DshMessage, DshSession }

export interface CreateDshHostPortOptions {
	session: DshSession
	measure: (session: DshSession) => { nodes?: Array<{ seq: number; tokens: number }> }
	pruneSession?: (session: DshSession) => void
	commitSpan: (request: SpanCommitRequest, signal?: AbortSignal) => Promise<SpanCommitResult>
	modelWindow?: () => ModelWindowInfo | null
	warn?: (message: string, error?: unknown) => void
}

/** Build a `HarnessHostPort` binding one DSH session to `AttentionOrchestrator`. */
export function createDshHostPort(options: CreateDshHostPortOptions): HarnessHostPort {
	const { session, measure, pruneSession, commitSpan, modelWindow, warn } = options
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
		modelWindow,
		warn,
	}
}
