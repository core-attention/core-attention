/**
 * The pyramid policy: window budgeting, tier classification, and the LSM
 * demotion/merge decision. Pure functions — no session, no I/O, no harness imports.
 *
 * Layout invariant maintained by every transition:
 *
 *     [system] [HEAVY...] [MID...] [LIGHT...] [work verbatim...]
 *
 * @module @core-attention/core/pyramid
 */

import { TIERS } from './extractive.js'
import type { ClassifiedNode, Tier, Transition } from './protocol.js'

const MERGE_TARGET: Readonly<Record<Tier, Tier>> = Object.freeze({
	LIGHT: 'MID',
	MID: 'HEAVY',
	HEAVY: 'HEAVY',
})

const MIN_VIABLE_SHADOW_TOKENS = 700
const DEFAULT_MERGE_FLOOR_TOKENS = 12000

export interface WindowPlan {
	coreMemory: number
	heavy: number
	mid: number
	light: number
	work: number
	triggerRatio: number
	maxTransitionsPerCall: number
	growthFloorTokens: number
	minStepsBetweenTransitions: number
	maxTransitionsPerTurn: number
	minShrinkRatio: number
	auto: boolean
	localFold: boolean
	lightLogFraction: number
	lightLocalCapTokens: number
	localShrinkRatio: number
	minViableShadowTokens: number
	mergeFloorTokens: number
	allowHeavySelfMerge: boolean
}

export interface WindowAccounting {
	total: number
	work: number
	tierTokens: Record<Tier, number>
	tierCounts: Record<Tier, number>
	overBudget: boolean
	cap: number
}

/** Default window plan (64K verbatim work, LIGHT disabled by default, convergence guards enabled). */
export function defaultPlan(): WindowPlan {
	return {
		coreMemory: 8192,
		heavy: 65536,
		mid: 32768,
		light: 0,
		work: 65536,
		triggerRatio: 1,
		maxTransitionsPerCall: 4,
		growthFloorTokens: 8192,
		minStepsBetweenTransitions: 2,
		maxTransitionsPerTurn: 6,
		minShrinkRatio: 0.1,
		auto: true,
		localFold: true,
		lightLogFraction: 0.5,
		lightLocalCapTokens: 8192,
		localShrinkRatio: 0.85,
		minViableShadowTokens: MIN_VIABLE_SHADOW_TOKENS,
		mergeFloorTokens: DEFAULT_MERGE_FLOOR_TOKENS,
		allowHeavySelfMerge: false,
	}
}

/** Window ceiling implied by a plan. */
export function windowCap(plan: Pick<WindowPlan, 'coreMemory' | 'heavy' | 'mid' | 'light' | 'work'>): number {
	return plan.coreMemory + plan.heavy + plan.mid + plan.light + plan.work
}

/** Merge a partial config over defaults into a complete, detached window plan. */
export function resolvePlan(config?: Record<string, unknown> | null): WindowPlan {
	const plan = defaultPlan()
	const source = (config ?? {}) as Record<string, unknown>
	const windowCfg = (source.window ?? {}) as Record<string, unknown>
	for (const key of ['coreMemory', 'heavy', 'mid', 'light', 'work'] as const) {
		const value = windowCfg[key]
		if (typeof value === 'number' && Number.isFinite(value) && value >= 0) plan[key] = value
	}
	for (const key of [
		'triggerRatio',
		'maxTransitionsPerCall',
		'growthFloorTokens',
		'minStepsBetweenTransitions',
		'maxTransitionsPerTurn',
		'minShrinkRatio',
		'lightLogFraction',
		'lightLocalCapTokens',
		'localShrinkRatio',
		'minViableShadowTokens',
		'mergeFloorTokens',
	] as const) {
		const value = source[key]
		if (typeof value === 'number' && Number.isFinite(value) && value >= 0) plan[key] = value
	}
	if (typeof source.auto === 'boolean') plan.auto = source.auto
	if (typeof source.localFold === 'boolean') plan.localFold = source.localFold
	if (typeof source.allowHeavySelfMerge === 'boolean') plan.allowHeavySelfMerge = source.allowHeavySelfMerge
	return plan
}

/** Budget accounting for a classified surface. */
export function account(nodes: readonly ClassifiedNode[], plan: WindowPlan): WindowAccounting {
	let total = 0
	let work = 0
	const tierTokens: Record<Tier, number> = { LIGHT: 0, MID: 0, HEAVY: 0 }
	const tierCounts: Record<Tier, number> = { LIGHT: 0, MID: 0, HEAVY: 0 }
	for (const node of nodes) {
		total += node.tokens
		if (node.kind === 'work') work += node.tokens
		else if (node.kind === 'tier' && node.tier) {
			tierTokens[node.tier] += node.tokens
			tierCounts[node.tier] += 1
		}
	}
	const cap = windowCap(plan)
	return { total, work, tierTokens, tierCounts, overBudget: total > cap, cap }
}

/**
 * Choose the single next tier transition, or null when the window is already
 * inside budget and no tier is due for a merge.
 */
export function planNextTransition(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	balancedBefore?: (seq: number) => boolean,
	balancedAfter?: (seq: number) => boolean,
): Transition | null {
	const before = balancedBefore ?? (() => true)
	const after = balancedAfter ?? (() => true)
	const stats = account(nodes, plan)

	const target = plan.work * plan.triggerRatio
	if (stats.work > target && plan.light + plan.mid + plan.heavy > 0) {
		const demote = planDemote(nodes, plan, stats, before, after)
		if (demote) return demote
	}

	for (const tier of TIERS) {
		if (tier === 'LIGHT' && plan.light <= 0) continue
		if (tier === 'HEAVY' && !plan.allowHeavySelfMerge) continue
		const to = MERGE_TARGET[tier]
		if (to === 'MID' && plan.mid <= 0) continue
		if (to === 'HEAVY' && plan.heavy <= 0) continue
		if (stats.tierCounts[tier] < 2) continue
		const merge = planMerge(nodes, tier, to, plan, before, after)
		if (merge) return merge
	}
	return null
}

function planDemote(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	stats: WindowAccounting,
	before: (seq: number) => boolean,
	after: (seq: number) => boolean,
): Transition | null {
	const workIdx: number[] = []
	for (let i = 0; i < nodes.length; i += 1) if (nodes[i].kind === 'work') workIdx.push(i)
	if (workIdx.length === 0) return null

	const excess = stats.work - plan.work * plan.triggerRatio
	let acc = 0
	let endIdx = -1
	for (const i of workIdx) {
		acc += nodes[i].tokens
		if (acc >= excess && after(nodes[i].seq)) {
			endIdx = i
			break
		}
	}
	if (endIdx < 0) return null

	const startIdx = workIdx[0]
	if (!before(nodes[startIdx].seq)) return null

	const span = nodes.slice(startIdx, endIdx + 1)
	if (span.length === 0) return null
	const fromTok = span.reduce((total, node) => total + node.tokens, 0)
	const floor = plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS
	if (fromTok < floor) return null

	const to: Tier = plan.light > 0 ? 'LIGHT' : 'MID'
	return {
		op: 'demote',
		start: nodes[startIdx].seq,
		end: nodes[endIdx].seq,
		to,
		fromTok,
		fromCount: span.length,
	}
}

function planMerge(
	nodes: readonly ClassifiedNode[],
	tier: Tier,
	to: Tier,
	plan: WindowPlan,
	before: (seq: number) => boolean,
	after: (seq: number) => boolean,
): Transition | null {
	const positions: number[] = []
	for (let i = 0; i < nodes.length; i += 1) {
		const node = nodes[i]
		if (node.kind === 'tier' && node.tier === tier) positions.push(i)
	}
	if (positions.length < 2) return null

	for (let k = 0; k + 1 < positions.length; k += 1) {
		const a = positions[k]
		const b = positions[k + 1]
		if (b !== a + 1) continue
		if (!before(nodes[a].seq) || !after(nodes[b].seq)) continue
		const fromTok = nodes[a].tokens + nodes[b].tokens
		const floor = Math.max(
			plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS,
			plan.mergeFloorTokens ?? DEFAULT_MERGE_FLOOR_TOKENS,
		)
		if (fromTok < floor) continue
		return {
			op: 'merge',
			start: nodes[a].seq,
			end: nodes[b].seq,
			to,
			fromTok,
			fromCount: 2,
		}
	}
	return null
}

/** Run the policy to a fixpoint for one call, bounded by `plan.maxTransitionsPerCall`. */
export function runPolicy(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	apply: (transition: Transition) => ClassifiedNode[],
	balancedBefore?: (seq: number) => boolean,
	balancedAfter?: (seq: number) => boolean,
): Transition[] {
	const done: Transition[] = []
	let current = nodes
	for (let i = 0; i < plan.maxTransitionsPerCall; i += 1) {
		const transition = planNextTransition(current, plan, balancedBefore, balancedAfter)
		if (!transition) break
		current = apply(transition)
		done.push(transition)
	}
	return done
}
