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
import { describeField, unwrapConfig, volatileField } from './config-utils.js'
import { configSchema } from './config-schema.js'
import { DshSessionLogPort } from './dsh-port.js'
import type { DshSession } from './dsh-port.js'
import {
	readHistoryTool,
	searchHistoryTool,
	updateCoreMemoryTool,
	updateTaskPlanTool,
	windowStatusTool,
} from './dsh-tools.js'
import type { ToolObserver } from './dsh-tools.js'
import CoreAttentionDshEngine from './engine.js'

class CoreAttentionPlugin extends CoreAttentionDshEngine {
	static override inject = [...new Set([...CoreAttentionDshEngine.inject, 'tools', 'systemPrompt'])]
	static override Config = configSchema({
		searchTopK: volatileField(
			describeField(z.number(), 'Legacy topK override for search_history (prefer recall.topK).'),
		),
	})

	recallRegistered = false

	constructor(ctx: DshContext, config: Record<string, unknown> = {}) {
		super(ctx, config)
		const onDebug: ToolObserver = (event) => this._recordToolEvent(event)
		this._registerTaskPlanTool(onDebug)
		this._registerRecallTools(config, onDebug)
		this._registerProtocol(ctx)

		const settings = this.orchestrator.settings
		const plan = settings.plan
		const cap = windowCap(plan)
		ctx.logger?.info?.(
			`core-attention: active — window cap ${cap} tokens ` +
				`(core ${plan.coreMemory}, heavy ${plan.heavy}, mid ${plan.mid}, ` +
				`light ${plan.light}, work ${plan.work}), ` +
				`auto=${String(plan.auto)}, recall tools=${String(this.recallRegistered)}, ` +
				`preset=${settings.preset}, observeOnly=${String(settings.observeOnly)}, ` +
				`retriever=${this.retrieverMode}, debug=${settings.debug.enabled ? settings.debug.level : 'off'}`,
		)
	}

	private _registerTaskPlanTool(onDebug: ToolObserver): void {
		this._register(updateTaskPlanTool(this.orchestrator, { onDebug }))
	}

	private _registerRecallTools(config: Record<string, unknown>, onDebug: ToolObserver): void {
		this.recallRegistered = false
		const unwrapped = unwrapConfig(config)
		const recallCfg = (unwrapped.recall ?? {}) as Record<string, unknown>
		if (!this.orchestrator.settings.recall.enabled || recallCfg.enabled === false) return
		const explicitTopK = typeof unwrapped.searchTopK === 'number' ? unwrapped.searchTopK : undefined
		this._register(searchHistoryTool(this.orchestrator, { ...(explicitTopK !== undefined ? { topK: explicitTopK } : {}), onDebug }))
		this._register(readHistoryTool(this.orchestrator, { onDebug }))
		this._register(updateCoreMemoryTool(this.orchestrator, { onDebug }))
		this._register(windowStatusTool(this, { onDebug }))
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
export {
	compareVersions,
	normalizeUpdateChannel,
	readPackageVersion,
	UpdateChecker,
} from './update-checker.js'
export type { UpdateCheckResult, UpdateConfig, UpdateCheckerOptions } from './update-checker.js'
export { probeEmbedding } from './embedding-probe.js'
export { createRouteHandlers, registerHostRoutes, ROUTE_PATHS, ROUTE_PREFIX } from './routes.js'
export { summarizeSettings } from './settings-summary.js'
export { describeField, requiresReloadFields, unwrapConfig, unwrapVolatile, volatileField } from './config-utils.js'
