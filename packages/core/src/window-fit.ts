/**
 * Pure, deterministic model-window-aware budget clamping and dynamic stop-line
 * resolution. Zero I/O, zero dependencies.
 *
 * @module @core-attention/core/window-fit
 */

import type { GuardPolicy } from './guards.js'
import { windowCap } from './pyramid.js'
import type { WindowPlan } from './pyramid.js'
import type { ModelWindowInfo } from './protocol.js'
import { BUDGET_PRESETS, PRESETS } from './settings.js'
import type { BudgetPresetName, PresetName } from './settings.js'

/** Resolved effective window budgets and guard overrides for an active model. */
export interface EffectiveWindowResolution {
	plan: WindowPlan
	guards: GuardPolicy
	effectivePreset: PresetName
	clamped: boolean
	clampedFrom: PresetName | null
	originalCap: number
	effectiveCap: number
	modelContextWindow: number | null
	usableWindow: number | null
	autoStopLineTokens: number | null
}

export interface ResolveEffectiveWindowOptions {
	plan: WindowPlan
	guards: GuardPolicy
	preset: PresetName
	modelWindow?: ModelWindowInfo | null
}

const MIN_USABLE_WINDOW = 8192
const MIN_SAFE_CAP = 12288
const DEFAULT_OUTPUT_RATIO = 0.15
const MAX_OUTPUT_RATIO = 0.35
const DEFAULT_OVERHEAD_FRACTION = 0.13
const DEFAULT_OVERHEAD_CAP = 20480
const MAX_OVERHEAD_RATIO = 0.35
const SAFE_CAP_RATIO = 0.96
const STOP_LINE_CEILING_RATIO = 0.92

function presetWindow(preset: BudgetPresetName): Record<string, unknown> {
	return (PRESETS[preset].window ?? {}) as Record<string, unknown>
}

function presetNumber(preset: BudgetPresetName, key: string): number | undefined {
	const source = PRESETS[preset]
	const value = source[key]
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function presetRetainTail(preset: BudgetPresetName): number | undefined {
	const guards = PRESETS[preset].guards
	if (guards === null || typeof guards !== 'object') return undefined
	const value = (guards as Record<string, unknown>).retainTailTokens
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function windowNumber(window: Record<string, unknown>, key: string): number | undefined {
	const value = window[key]
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Order budget presets from largest cap to smallest. */
function presetsLargestFirst(): BudgetPresetName[] {
	return [...BUDGET_PRESETS].sort((a, b) => windowCap(resolvePresetWindow(b)) - windowCap(resolvePresetWindow(a)))
}

function resolvePresetWindow(preset: BudgetPresetName): Pick<WindowPlan, 'coreMemory' | 'heavy' | 'mid' | 'light' | 'work'> {
	const source = presetWindow(preset)
	return {
		coreMemory: windowNumber(source, 'coreMemory') ?? 0,
		heavy: windowNumber(source, 'heavy') ?? 0,
		mid: windowNumber(source, 'mid') ?? 0,
		light: windowNumber(source, 'light') ?? 0,
		work: windowNumber(source, 'work') ?? 0,
	}
}

/**
 * Pick the first budget preset (largest to smallest) whose total cap fits inside
 * `safeCap`. Returns null when even the smallest preset (`tight`) does not fit.
 */
function pickFittingPreset(safeCap: number): BudgetPresetName | null {
	for (const preset of presetsLargestFirst()) {
		if (windowCap(resolvePresetWindow(preset)) <= safeCap) return preset
	}
	return null
}

/**
 * Merge a fitting budget preset's window and guard floors into the caller's plan.
 * Explicit user values are preserved; only missing or looser values are replaced
 * by the preset so user-configured tighter settings never get raised.
 */
function applyFittingPresets(plan: WindowPlan, guards: GuardPolicy, target: BudgetPresetName): { plan: WindowPlan; guards: GuardPolicy } {
	const presetWin = resolvePresetWindow(target)
	const merged: WindowPlan = { ...plan, ...presetWin }
	const growth = presetNumber(target, 'growthFloorTokens')
	if (growth !== undefined) {
		merged.growthFloorTokens = Math.min(plan.growthFloorTokens, growth)
	}
	const retainTail = presetRetainTail(target)
	const nextGuards: GuardPolicy = { ...guards }
	if (retainTail !== undefined) {
		nextGuards.retainTailTokens =
			guards.retainTailTokens > 0 ? Math.min(guards.retainTailTokens, retainTail) : retainTail
	}
	return { plan: merged, guards: nextGuards }
}

/**
 * Proportionally scale the smallest (`tight`) preset down so its total cap fits
 * `safeCap`, preserving every structural tier budget and scaling guard floors so
 * demotion/merge guards cannot deadlock against the squeezed window.
 */
function scalePresetToCap(preset: BudgetPresetName, safeCap: number): {
	window: Pick<WindowPlan, 'coreMemory' | 'heavy' | 'mid' | 'light' | 'work'>
	growthFloorTokens: number
	retainTailTokens: number
} {
	const base = resolvePresetWindow(preset)
	const baseCap = windowCap(base)
	const ratio = baseCap > 0 ? Math.min(1, safeCap / baseCap) : 1
	const scale = (value: number, min: number): number => {
		if (value <= 0) return 0
		return Math.max(min, Math.floor(value * ratio))
	}
	const scaledWindow = {
		coreMemory: scale(base.coreMemory, 1),
		heavy: scale(base.heavy, 1),
		mid: scale(base.mid, 1),
		light: base.light > 0 ? scale(base.light, 1) : 0,
		work: scale(base.work, 1),
	}
	// Guarantee the scaled total never drifts above safeCap due to per-bucket floors.
	const total = windowCap(scaledWindow)
	if (total > safeCap) {
		const excess = total - safeCap
		const workBefore = scaledWindow.work
		const nextWork = Math.max(1, workBefore - excess)
		scaledWindow.work = nextWork
		const stillOver = windowCap(scaledWindow) - safeCap
		if (stillOver > 0) {
			const reduce = (key: 'coreMemory' | 'mid' | 'heavy'): void => {
				if (stillOver <= 0) return
				const prev = scaledWindow[key]
				const delta = Math.min(prev > 1 ? prev - 1 : 0, windowCap(scaledWindow) - safeCap)
				scaledWindow[key] = prev - delta
			}
			reduce('heavy')
			reduce('mid')
			reduce('coreMemory')
		}
	}
	const growthBase = presetNumber(preset, 'growthFloorTokens') ?? 0
	const retainBase = presetRetainTail(preset) ?? 0
	return {
		window: scaledWindow,
		growthFloorTokens: growthBase > 0 ? Math.max(1, Math.floor(growthBase * ratio)) : growthBase,
		retainTailTokens: retainBase > 0 ? Math.max(1, Math.floor(retainBase * ratio)) : retainBase,
	}
}

/**
 * Resolve the effective window plan, guards, preset metadata, and stop line for
 * an optional active model window.
 *
 * Pure and deterministic: inputs are never mutated, and outputs are fresh objects.
 */
export function resolveEffectiveWindow(options: ResolveEffectiveWindowOptions): EffectiveWindowResolution {
	const originalPlan = options.plan
	const originalGuards = options.guards
	const preset = options.preset
	const originalCap = windowCap(originalPlan)
	const modelWindow = options.modelWindow ?? null

	if (
		modelWindow === null ||
		!Number.isFinite(modelWindow.contextWindow) ||
		modelWindow.contextWindow <= 0
	) {
		return {
			plan: { ...originalPlan },
			guards: { ...originalGuards },
			effectivePreset: preset,
			clamped: false,
			clampedFrom: null,
			originalCap,
			effectiveCap: originalCap,
			modelContextWindow: null,
			usableWindow: null,
			autoStopLineTokens: null,
		}
	}

	const cw = Math.floor(modelWindow.contextWindow)
	const outputReserve = Math.min(
		Math.max(0, modelWindow.maxTokens ?? Math.floor(cw * DEFAULT_OUTPUT_RATIO)),
		Math.floor(cw * MAX_OUTPUT_RATIO),
	)
	const usableWindow = Math.max(MIN_USABLE_WINDOW, cw - outputReserve)
	const overhead = Math.min(
		Math.max(
			0,
			modelWindow.fixedOverheadTokens ?? Math.min(DEFAULT_OVERHEAD_CAP, Math.floor(usableWindow * DEFAULT_OVERHEAD_FRACTION)),
		),
		Math.floor(usableWindow * MAX_OVERHEAD_RATIO),
	)
	const safeCap = Math.max(MIN_SAFE_CAP, Math.floor((usableWindow - overhead) * SAFE_CAP_RATIO))

	let effectivePlan: WindowPlan = { ...originalPlan }
	let effectiveGuards: GuardPolicy = { ...originalGuards }
	let effectivePreset: PresetName = preset
	let clamped = false
	let clampedFrom: PresetName | null = null

	if (originalCap > safeCap) {
		const fitting = pickFittingPreset(safeCap)
		if (fitting !== null) {
			const applied = applyFittingPresets(originalPlan, originalGuards, fitting)
			effectivePlan = applied.plan
			effectiveGuards = applied.guards
			effectivePreset = fitting
		} else {
			const scaled = scalePresetToCap('tight', safeCap)
			effectivePlan = {
				...originalPlan,
				...scaled.window,
				growthFloorTokens: originalPlan.growthFloorTokens > 0
					? Math.min(originalPlan.growthFloorTokens, scaled.growthFloorTokens)
					: scaled.growthFloorTokens,
			}
			effectiveGuards = {
				...originalGuards,
				retainTailTokens:
					originalGuards.retainTailTokens > 0
						? Math.min(originalGuards.retainTailTokens, scaled.retainTailTokens)
						: scaled.retainTailTokens,
			}
			effectivePreset = 'tight'
		}
		clamped = true
		clampedFrom = preset
	}

	const effectiveCap = windowCap(effectivePlan)
	const autoStopLine = Math.min(
		Math.floor(usableWindow * STOP_LINE_CEILING_RATIO),
		Math.max(Math.ceil(effectiveCap * 1.15), Math.floor(usableWindow * 0.8)),
	)

	let autoStopLineTokens: number | null = null
	if (effectiveGuards.stopLineTokens === 0) {
		effectiveGuards.stopLineTokens = autoStopLine
		autoStopLineTokens = autoStopLine
	} else {
		const hardCeiling = Math.floor(usableWindow * STOP_LINE_CEILING_RATIO)
		if (effectiveGuards.stopLineTokens > hardCeiling) {
			effectiveGuards.stopLineTokens = hardCeiling
		}
	}

	return {
		plan: effectivePlan,
		guards: effectiveGuards,
		effectivePreset,
		clamped,
		clampedFrom,
		originalCap,
		effectiveCap,
		modelContextWindow: cw,
		usableWindow,
		autoStopLineTokens,
	}
}
