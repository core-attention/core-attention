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
import { register } from 'node:module'
import { describe, it } from 'node:test'

const STUB_SOURCE = `
export default class BasicCompactionEngine {
	constructor(ctx, config = {}) {
		globalThis.__coreAttentionBasicConfig = config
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

const LOADER_SOURCE = `
const STUBS = ${JSON.stringify({
	'@deepseek-ai/dsh-compaction-basic': 'data:text/javascript,' + encodeURIComponent(STUB_SOURCE),
	'@deepseek-ai/dsh-llm': 'data:text/javascript,' + encodeURIComponent(LLM_STUB_SOURCE),
	'@deepseek-ai/schemastery': 'data:text/javascript,' + encodeURIComponent(SCHEMASTERY_STUB_SOURCE),
	'@deepseek-ai/dsh-compaction': 'data:text/javascript,' + encodeURIComponent(COMPACTION_STUB_SOURCE),
})};
export async function resolve(specifier, context, nextResolve) {
	if (Object.hasOwn(STUBS, specifier)) {
		return { url: STUBS[specifier], shortCircuit: true }
	}
	return nextResolve(specifier, context)
}
`

register('data:text/javascript,' + encodeURIComponent(LOADER_SOURCE))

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
