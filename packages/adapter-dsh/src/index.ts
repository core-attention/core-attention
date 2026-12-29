/**
 * `@core-attention/dsh` — DeepSeek Harness composition root.
 *
 * Exports the Cordis service-class plugin subclassing `CoreAttentionDshEngine`,
 * registering recall/status tools, the CONTEXT PROTOCOL system prompt section,
 * and session-disposal cleanup on the same service lifetime.
 *
 * @module @core-attention/dsh
 */

import { windowCap } from '@core-attention/core'
import { PROTOCOL_ORDER, PROTOCOL_SECTION } from '@core-attention/runtime'
import type { DshContext } from '@deepseek-ai/dsh-compaction-basic'
import z from '@deepseek-ai/schemastery'
import { configSchema } from './config-schema.js'
import { DshSessionLogPort } from './dsh-port.js'
import type { DshSession } from './dsh-port.js'
import { readHistoryTool, searchHistoryTool, updateCoreMemoryTool, windowStatusTool } from './dsh-tools.js'
import CoreAttentionDshEngine from './engine.js'

class CoreAttentionPlugin extends CoreAttentionDshEngine {
	static override inject = [...new Set([...CoreAttentionDshEngine.inject, 'tools', 'systemPrompt'])]
	static override Config = configSchema({ searchTopK: z.number() })

	recallRegistered = false

	constructor(ctx: DshContext, config: Record<string, unknown> = {}) {
		super(ctx, config)
		this._registerRecallTools(config)
		this._registerProtocol(ctx)
		ctx.on('session/disposed', (session: DshSession) => this._forgetSession(session))

		const plan = this.orchestrator.settings.plan
		const cap = windowCap(plan)
		ctx.logger?.info?.(
			`core-attention: active — window cap ${cap} tokens ` +
				`(work ${plan.work}, light ${plan.light}, mid ${plan.mid}, ` +
				`heavy ${plan.heavy}, core ${plan.coreMemory}), ` +
				`auto=${String(plan.auto)}, recall tools=${String(this.recallRegistered)}, ` +
				`preset=${this.orchestrator.settings.preset}, observeOnly=${String(this.orchestrator.settings.observeOnly)}, ` +
				`retriever=${this.retrieverMode}`,
		)
	}

	private _registerRecallTools(config: Record<string, unknown>): void {
		this.recallRegistered = false
		const recallCfg = (config.recall ?? {}) as Record<string, unknown>
		if (!this.orchestrator.settings.recall.enabled || recallCfg.enabled === false) return
		const explicitTopK =
			typeof config.searchTopK === 'number'
				? config.searchTopK
				: typeof recallCfg.topK === 'number'
					? recallCfg.topK
					: this.orchestrator.settings.recall.topK
		this._register(searchHistoryTool(this.orchestrator, { topK: explicitTopK }))
		this._register(readHistoryTool(this.orchestrator))
		this._register(updateCoreMemoryTool(this.orchestrator))
		this._register(windowStatusTool(this))
		this.recallRegistered = true
	}

	private _register(tool: unknown): void {
		try {
			this.ctx.tools.register(tool)
		} catch (error) {
			const name = (tool as { name?: string } | null)?.name ?? '?'
			this._warn(`could not register tool ${name}`, error)
		}
	}

	private _registerProtocol(ctx: DshContext): void {
		try {
			ctx.systemPrompt.section({
				name: PROTOCOL_SECTION,
				order: PROTOCOL_ORDER,
				text: (context?: unknown) => {
					const session = (context as { agent?: { session?: DshSession } } | undefined)?.agent?.session
					return this.orchestrator.renderProtocol(session ? new DshSessionLogPort(session) : null)
				},
			})
		} catch (error) {
			this._warn('could not register the context protocol', error)
		}
	}
}

export default CoreAttentionPlugin
export { CoreAttentionPlugin, CoreAttentionDshEngine, configSchema, DshSessionLogPort }
