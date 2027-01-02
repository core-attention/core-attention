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
import type { ClassifiedNode, SemanticAnchor, Tier, Transition } from './protocol.js'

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

/** Default window plan. */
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
		allowHeavySelfMerge: true,
	}
}

/** Window ceiling implied by a plan. */
export function windowCap(plan: Pick<WindowPlan, 'coreMemory' | 'heavy' | 'mid' | 'light' | 'work'>): number {
	return plan.coreMemory + plan.heavy + plan.mid + plan.light + plan.work
}

/** Per-tier budget for a pyramid tier. */
export function tierBudget(plan: WindowPlan, tier: Tier): number {
	return tier === 'LIGHT' ? plan.light : tier === 'MID' ? plan.mid : plan.heavy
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
	maxEndSeq?: number,
): Transition | null {
	const before = balancedBefore ?? (() => true)
	const after = balancedAfter ?? (() => true)
	const stats = account(nodes, plan)

	const target = plan.work * plan.triggerRatio
	if (stats.work > target && plan.light + plan.mid + plan.heavy > 0) {
		const demote = planDemote(nodes, plan, stats, before, after, maxEndSeq)
		if (demote) return demote
	}

	for (const tier of TIERS) {
		if (tier === 'LIGHT' && plan.light <= 0) continue
		if (tier === 'HEAVY' && !plan.allowHeavySelfMerge) continue
		const to = MERGE_TARGET[tier]
		if (tierBudget(plan, to) <= 0) continue
		if (stats.tierCounts[tier] < 2) continue
		const overTier = stats.tierTokens[tier] > tierBudget(plan, tier)
		if (!overTier && !stats.overBudget) continue
		const merge = planMerge(nodes, tier, to, plan, before, after, overTier || stats.overBudget)
		if (merge) return merge
	}
	return null
}

/**
 * Collect contiguous, strictly-monotonic (by `seq`) work spans from the surface.
 *
 * A DSH `replace(start, end)` shadows every surface node with `start <= seq <= end`,
 * so a transition must only cover a slice that spans strictly increasing seqs
 * without crossing any tier/system node. When a newer-seq work node (e.g. a
 * replaced node at seq 905) appears in array order ahead of older work nodes
 * (seq 442..622), it cannot be included in the same span: the span start/end
 * would invert. We therefore walk the array once and break runs whenever the
 * seq decreases or a non-work node intervenes, then choose the earliest
 * monotonic run that can satisfy `before`/`after`.
 */
function contiguousWorkRuns(
	nodes: readonly ClassifiedNode[],
	options: { maxEndSeq?: number } = {},
): Array<{ indices: number[]; startIdx: number; startSeq: number }> {
	const runs: Array<{ indices: number[]; startIdx: number; startSeq: number }> = []
	let current: number[] = []
	const flush = () => {
		if (current.length === 0) return
		runs.push({ indices: current, startIdx: current[0], startSeq: nodes[current[0]].seq })
		current = []
	}
	for (let i = 0; i < nodes.length; i += 1) {
		const node = nodes[i]
		if (node.kind !== 'work') {
			flush()
			continue
		}
		if (options.maxEndSeq !== undefined && node.seq > options.maxEndSeq) {
			flush()
			continue
		}
		if (current.length > 0) {
			const prev = nodes[current[current.length - 1]]
			if (!(node.seq > prev.seq)) {
				// Out-of-order newer-seq node (or duplicate) ahead of older work nodes:
				// break the run so a start > end transition can never be emitted.
				flush()
			}
		}
		current.push(i)
	}
	flush()
	return runs
}

/** Cumulative token sum of the leading work nodes in a run. */
function runPrefixTokens(nodes: readonly ClassifiedNode[], indices: readonly number[], k: number): number {
	let total = 0
	for (let i = 0; i <= k && i < indices.length; i += 1) total += nodes[indices[i]].tokens
	return total
}

function planDemote(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	stats: WindowAccounting,
	before: (seq: number) => boolean,
	after: (seq: number) => boolean,
	maxEndSeq?: number,
): Transition | null {
	const runs = contiguousWorkRuns(nodes, { maxEndSeq })
	if (runs.length === 0) return null

	const excess = stats.work - plan.work * plan.triggerRatio
	const floor = plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS
	const to: Tier = plan.light > 0 ? 'LIGHT' : 'MID'
	// Pick the earliest monotonic run that can form a valid span satisfying
	// `before`/`after`, the token excess, and the minimum viable shadow floor.
	let fallback: Transition | null = null
	for (const run of runs) {
		const startIdx = run.startIdx
		if (!before(nodes[startIdx].seq)) continue
		let acc = 0
		for (let k = 0; k < run.indices.length; k += 1) {
			const i = run.indices[k]
			acc += nodes[i].tokens
			if (acc < excess || !after(nodes[i].seq)) continue
			const fromTok = runPrefixTokens(nodes, run.indices, k)
			if (fromTok < floor) continue
			const start = nodes[startIdx].seq
			const end = nodes[i].seq
			if (!(start <= end)) continue
			const transition: Transition = {
				op: 'demote',
				start,
				end,
				to,
				fromTok,
				fromCount: k + 1,
			}
			// If the run's first elements already exceed the excess on the first
			// eligible node, use it immediately; otherwise remember as fallback.
			if (k === 0 || acc >= excess) return transition
			if (!fallback) fallback = transition
		}
	}
	return fallback
}

/**
 * One completed semantic unit from the task plan (a finished chapter or
 * finished section) mapped to a log seq range.
 */
export interface SemanticUnit {
	kind: 'chapter' | 'section'
	chapterIndex: number
	subtaskIndex?: number
	title: string
	outcome?: string
	startSeq: number
	endSeq: number
}

/**
 * Pick the oldest completed semantic unit that can be compressed as a whole.
 *
 * Units are chosen oldest-first (`endSeq`, then `startSeq`), never include an
 * active section (`endSeq >= activeStartSeq`), never contain existing tier
 * summaries (avoiding summary-of-summary), and must satisfy token and pairing
 * balance gates. A chapter unit supersedes its own section units so a fully
 * completed chapter is compressed as one unit rather than split.
 */
export function planSemanticTransition(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	units: readonly SemanticUnit[],
	balancedBefore?: (seq: number) => boolean,
	balancedAfter?: (seq: number) => boolean,
	activeStartSeq?: number | null,
): Transition | null {
	if (!Array.isArray(units) || units.length === 0) return null
	const before = balancedBefore ?? (() => true)
	const after = balancedAfter ?? (() => true)
	const floor = plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS

	const chapterUnitIndices = new Set<number>()
	for (const unit of units) {
		if (unit && unit.kind === 'chapter') chapterUnitIndices.add(unit.chapterIndex)
	}

	const candidates = units
		.filter(
			(unit): unit is SemanticUnit =>
				unit !== null &&
				typeof unit === 'object' &&
				typeof unit.startSeq === 'number' &&
				typeof unit.endSeq === 'number' &&
				Number.isFinite(unit.startSeq) &&
				Number.isFinite(unit.endSeq) &&
				unit.endSeq >= unit.startSeq,
		)
		.filter((unit) => !(unit.kind === 'section' && chapterUnitIndices.has(unit.chapterIndex)))
		.filter(
			(unit) =>
				typeof activeStartSeq !== 'number' ||
				!Number.isFinite(activeStartSeq) ||
				unit.endSeq < activeStartSeq,
		)
		.sort((a, b) => a.endSeq - b.endSeq || a.startSeq - b.startSeq)

	for (const unit of candidates) {
		const span = nodes
			.filter((node) => node.seq >= unit.startSeq && node.seq <= unit.endSeq)
			.sort((a, b) => a.seq - b.seq)
		if (span.length === 0) continue
		// Do not re-summarize an existing tier or cut through a system node.
		if (span.some((node) => node.kind !== 'work')) continue
		const first = span[0]
		const last = span[span.length - 1]
		if (!before(first.seq) || !after(last.seq)) continue
		const fromTok = span.reduce((total, node) => total + node.tokens, 0)
		if (fromTok <= 0 || fromTok < floor) continue

		const semantic: SemanticAnchor = {
			kind: unit.kind,
			chapterIndex: unit.chapterIndex,
			...(unit.subtaskIndex !== undefined ? { subtaskIndex: unit.subtaskIndex } : {}),
			title: unit.title,
			...(unit.outcome !== undefined && unit.outcome !== '' ? { outcome: unit.outcome } : {}),
		}
		const to: Tier = plan.light > 0 ? 'LIGHT' : 'MID'
		return {
			op: 'demote',
			start: first.seq,
			end: last.seq,
			to,
			fromTok,
			fromCount: span.length,
			semantic,
		}
	}
	return null
}

/**
 * Fallback transition when total accounted tokens exceed the window cap even
 * though {@link planNextTransition} returned null (e.g. work sits inside its
 * own budget and tier nodes are not mergeable). Demotes the oldest balanced
 * work span worth summarizing, using the same destination tier rule as
 * `planDemote`: `LIGHT` when enabled, otherwise `MID`.
 */
export function planOverBudgetDemote(
	nodes: readonly ClassifiedNode[],
	plan: WindowPlan,
	balancedBefore?: (seq: number) => boolean,
	balancedAfter?: (seq: number) => boolean,
): Transition | null {
	const before = balancedBefore ?? (() => true)
	const after = balancedAfter ?? (() => true)
	const runs = contiguousWorkRuns(nodes)
	if (runs.length === 0) return null

	const floor = plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS
	const to: Tier = plan.light > 0 ? 'LIGHT' : 'MID'
	for (const run of runs) {
		const startIdx = run.startIdx
		if (!before(nodes[startIdx].seq)) continue
		let acc = 0
		for (let k = 0; k < run.indices.length; k += 1) {
			const i = run.indices[k]
			acc += nodes[i].tokens
			if (acc < floor || !after(nodes[i].seq)) continue
			const fromTok = runPrefixTokens(nodes, run.indices, k)
			if (fromTok <= 0 || fromTok < floor) continue
			const start = nodes[startIdx].seq
			const end = nodes[i].seq
			if (!(start <= end)) continue
			return {
				op: 'demote',
				start,
				end,
				to,
				fromTok,
				fromCount: k + 1,
			}
		}
	}
	return null
}

function planMerge(
	nodes: readonly ClassifiedNode[],
	tier: Tier,
	to: Tier,
	plan: WindowPlan,
	before: (seq: number) => boolean,
	after: (seq: number) => boolean,
	overBudget = false,
): Transition | null {
	const positions: number[] = []
	for (let i = 0; i < nodes.length; i += 1) {
		const node = nodes[i]
		if (node.kind === 'tier' && node.tier === tier) positions.push(i)
	}
	if (positions.length < 2) return null

	const minFloor = plan.minViableShadowTokens ?? MIN_VIABLE_SHADOW_TOKENS
	const floor = overBudget
		? minFloor
		: Math.max(minFloor, plan.mergeFloorTokens ?? DEFAULT_MERGE_FLOOR_TOKENS)

	for (let k = 0; k + 1 < positions.length; k += 1) {
		const a = positions[k]
		const b = positions[k + 1]
		if (b !== a + 1) continue
		if (!before(nodes[a].seq) || !after(nodes[b].seq)) continue
		const fromTok = nodes[a].tokens + nodes[b].tokens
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
