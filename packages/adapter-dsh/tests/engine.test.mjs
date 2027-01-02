/**
 * Tests for the DSH BasicCompactionEngine pass-through config built by
 * `CoreAttentionDshEngine` — specifically that redundant 32K `<recent-messages>`
 * quoting is disabled by default and respected when explicitly overridden.
 *
 * `@deepseek-ai/*` are peerDependencies (not installed in this workspace), so
 * this test installs Node's synchronous module hooks to stub the peer modules
 * before importing the compiled engine.
 */
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

const STUB_SOURCE = `
export const captured = { config: undefined }
export default class BasicCompactionEngine {
	constructor(ctx, config = {}) {
		captured.config = config
		this.ctx = ctx
	}
}
`
const LLM_STUB_SOURCE = `
export function createUserMessage(input) { return input }
export function freezeMessage(message) { return message }
`
const SCHEMASTERY_STUB_SOURCE = `
const chain = () => new Proxy(function () {}, {
  get: () => chain,
  apply: () => chain(),
})
const z = new Proxy({}, { get: () => () => chain() })
export default z
`
const COMPACTION_STUB_SOURCE = `
export function compactCheckpointSource(id) { return { kind: 'compact-checkpoint', compactionId: id } }
export function isCompactCheckpointSource(source) { return !!source && source.kind === 'compact-checkpoint' }
export function toolPairingBalancedBefore() { return true }
export function toolPairingBalancedAfter() { return true }
`

const CAPTURED = { config: undefined }
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === '@deepseek-ai/dsh-compaction-basic') {
			const source = STUB_SOURCE.replace(
				'captured.config = config',
				'globalThis.__coreAttentionBasicConfig = config',
			)
			return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
		}
		if (specifier === '@deepseek-ai/dsh-llm') {
			return { url: 'data:text/javascript,' + encodeURIComponent(LLM_STUB_SOURCE), shortCircuit: true }
		}
		if (specifier === '@deepseek-ai/schemastery') {
			return { url: 'data:text/javascript,' + encodeURIComponent(SCHEMASTERY_STUB_SOURCE), shortCircuit: true }
		}
		if (specifier === '@deepseek-ai/dsh-compaction') {
			return { url: 'data:text/javascript,' + encodeURIComponent(COMPACTION_STUB_SOURCE), shortCircuit: true }
		}
		return nextResolve(specifier, context)
	},
})

const { default: CoreAttentionDshEngine } = await import('../dist/engine.js')

function makeCtx() {
	return {
		tokenMeter: { measure: () => ({ nodes: [] }) },
		tools: { register: () => () => {} },
		systemPrompt: { section: () => {} },
		on: () => {},
		get: () => undefined,
		logger: { info: () => {}, warn: () => {}, error: () => {} },
	}
}

function capturedConfig() {
	return globalThis.__coreAttentionBasicConfig
}

describe('@core-attention/dsh engine BasicCompactionEngine config', () => {
	it('disables redundant quoteTokens (0) by default', () => {
		new CoreAttentionDshEngine(makeCtx(), { auto: false })
		assert.equal(capturedConfig()?.quoteTokens, 0)
	})

	it('passes through an explicit quoteTokens override', () => {
		new CoreAttentionDshEngine(makeCtx(), { auto: false, quoteTokens: 4096 })
		assert.equal(capturedConfig()?.quoteTokens, 4096)
	})

	it('does not set quoteTokens when an explicit quoteRatio is supplied', () => {
		new CoreAttentionDshEngine(makeCtx(), { auto: false, quoteRatio: 0.1 })
		const config = capturedConfig() ?? {}
		assert.equal(config.quoteRatio, 0.1)
		assert.equal(config.quoteTokens, undefined)
	})
})
