/**
 * Pure view model for the DSH runtime status pill and popover.
 *
 * No DOM, no React, no host imports: shared by the pill UI and node:test.
 * Owns formatting (compact token abbreviations and cache hit rate), tier
 * segment mapping (including unknown kinds aggregated into "other"), state
 * derivation, declined totals, temporary-preset validation, Core Memory
 * preview normalization, and anchor-to-viewport popover placement.
 *
 * @module @core-attention/dsh/client/pill/pill-model
 */

import { formatInt, formatTokens } from '../format.js'
import type {
	SessionCacheMetrics,
	SessionTierSummary,
	SessionTransitions,
} from '../host-api.js'

export type SegmentKind = 'core' | 'heavy' | 'mid' | 'light' | 'work' | 'other'

export const SEGMENT_ORDER: readonly SegmentKind[] = Object.freeze([
	'core',
	'heavy',
	'mid',
	'light',
	'work',
	'other',
])

export interface TierSegment {
	kind: SegmentKind
	tokens: number
	count: number
	percent: number
}

export interface DeclinedReason {
	reason: string
	count: number
}

export interface DeclinedBreakdown {
	total: number
	reasons: DeclinedReason[]
	top: DeclinedReason | null
}

export interface NormalizedCache {
	requests: number
	inputTokens: number
	cacheReadTokens: number
	uncachedInputTokens: number
	cacheHitRate: number
}

export interface NormalizedSessionStatus {
	sessionId: string
	available: boolean
	asOf: number | null
	total: number
	cap: number
	overBudget: boolean
	segments: TierSegment[]
	tiersTotal: number
	transitions: SessionTransitions
	declined: DeclinedBreakdown
	saturated: boolean
	cache: NormalizedCache | null
	frozen: boolean
	overridePreset: string | null
	effectivePreset: string
	clampedFrom: string | null
	modelContextWindow: number | null
	coreMemory: string
}

export type PillState = 'loading' | 'unavailable' | 'error' | 'frozen' | 'over-budget' | 'normal'

export interface PillStateInput {
	view: NormalizedSessionStatus | null
	loading?: boolean
	error?: string | null
}

export interface CoreMemoryPreview {
	text: string
	empty: boolean
	lineCount: number
}

export const TEMP_PRESET_VALUES: readonly string[] = Object.freeze(['tight', 'fusion', 'long', 'ultra'])
export const KNOWN_PRESETS: readonly string[] = Object.freeze(['tight', 'fusion', 'long', 'ultra'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegative(value: unknown): number {
	const num = finiteNumber(value)
	return num !== undefined && num > 0 ? num : 0
}

function booleanOr(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback
}

function trimmedString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : ''
}

/** Compact token label with K/M units: 90112 -> "90K", 54120 -> "54K", 1250000 -> "1.3M". */
export const formatCompactTokens = formatTokens

/** "54K / 90K" compact usage label. */
export function formatUsageShort(total: number, cap: number): string {
	return `${formatCompactTokens(total)} / ${formatCompactTokens(cap)}`
}

/** "54,120 / 90,112" full-precision usage label; callers append units. */
export function formatUsageFull(total: number, cap: number): string {
	return `${formatInt(total)} / ${formatInt(cap)}`
}

/** One-decimal cache hit percentage, or "—" when there is no request sample. */
export function formatHitRate(cache: NormalizedCache | SessionCacheMetrics | null | undefined): string {
	if (cache === null || cache === undefined || !isPlainRecord(cache)) return '—'
	const requests = nonNegative((cache as { requests?: unknown }).requests)
	if (requests <= 0) return '—'
	const rawRate = finiteNumber((cache as { cacheHitRate?: unknown }).cacheHitRate)
	let rate = rawRate !== undefined ? rawRate : 0
	if (rawRate === undefined) {
		const input = nonNegative((cache as { inputTokens?: unknown }).inputTokens)
		const read = nonNegative((cache as { cacheReadTokens?: unknown }).cacheReadTokens)
		rate = input > 0 ? read / input : 0
	}
	const clamped = Math.min(1, Math.max(0, rate))
	return `${(clamped * 100).toFixed(1)}%`
}

/** Map one raw snapshot tier key to its display bucket. Unknown kinds go to "other". */
export function segmentKindForTier(rawKey: string): SegmentKind {
	const key = String(rawKey ?? '')
		.trim()
		.toLowerCase()
		.replace(/[\s_-]+/g, '')
	if (key === 'system' || key === 'core' || key === 'corememory') {
		return 'core'
	}
	if (key === 'heavy') return 'heavy'
	if (key === 'mid') return 'mid'
	if (key === 'light') return 'light'
	if (key === 'work') return 'work'
	return 'other'
}

export function segmentsTotal(segments: readonly TierSegment[]): number {
	let sum = 0
	for (const segment of segments) sum += segment.tokens
	return sum
}

/**
 * Map actual snapshot tiers to ordered stacked-bar segments.
 * Zero-token buckets are hidden; percentages are relative to the larger of
 * `total` and the tier sum so the bar never overflows the displayed total.
 */
export function buildSegments(
	tiers: Record<string, SessionTierSummary> | undefined | null,
	total?: number,
): TierSegment[] {
	if (!isPlainRecord(tiers)) return []
	const buckets = new Map<SegmentKind, { tokens: number; count: number }>()
	for (const [rawKey, rawValue] of Object.entries(tiers)) {
		if (!isPlainRecord(rawValue)) continue
		const kind = segmentKindForTier(rawKey)
		const tokens = nonNegative(rawValue.tokens)
		const count = nonNegative(rawValue.count)
		if (tokens <= 0) continue
		const bucket = buckets.get(kind) ?? { tokens: 0, count: 0 }
		bucket.tokens += tokens
		bucket.count += count
		buckets.set(kind, bucket)
	}
	const sum = [...buckets.values()].reduce((acc, bucket) => acc + bucket.tokens, 0)
	const totalNumber = finiteNumber(total)
	const denominator = totalNumber !== undefined && totalNumber > 0 ? Math.max(totalNumber, sum) : sum
	const segments: TierSegment[] = []
	for (const kind of SEGMENT_ORDER) {
		const bucket = buckets.get(kind)
		if (bucket === undefined || bucket.tokens <= 0) continue
		const percent = denominator > 0 ? Math.round((bucket.tokens / denominator) * 10000) / 100 : 0
		segments.push({ kind, tokens: bucket.tokens, count: bucket.count, percent })
	}
	return segments
}

function normalizeReason(rawKey: string): string {
	const key = trimmedString(rawKey)
	if (key === 'declined') return key
	if (key.startsWith('declined_')) return key.slice('declined_'.length)
	if (key.startsWith('declined')) return key.slice('declined'.length)
	return key
}

/**
 * Aggregate declined counters. The Host snapshot includes both the aggregate
 * `declined` key and per-reason `declined_<reason>` keys, so summing every
 * value would double-count; prefer the aggregate when present and otherwise
 * sum the reason buckets.
 */
export function declinedBreakdown(declined: Record<string, number> | undefined | null): DeclinedBreakdown {
	if (!isPlainRecord(declined)) return { total: 0, reasons: [], top: null }
	let explicitTotal: number | null = null
	const reasons: DeclinedReason[] = []
	for (const [rawKey, rawValue] of Object.entries(declined)) {
		const count = nonNegative(rawValue)
		if (rawKey === 'declined') {
			explicitTotal = count
			continue
		}
		if (count <= 0) continue
		reasons.push({ reason: normalizeReason(rawKey), count })
	}
	const reasonSum = reasons.reduce((sum, entry) => sum + entry.count, 0)
	const total = explicitTotal !== null ? explicitTotal : reasonSum
	let top: DeclinedReason | null = null
	for (const entry of reasons) {
		if (top === null || entry.count > top.count) top = entry
	}
	return { total, reasons, top }
}

export function normalizeCache(raw: unknown): NormalizedCache | null {
	if (!isPlainRecord(raw)) return null
	const requests = nonNegative(raw.requests)
	const inputTokens = nonNegative(raw.inputTokens)
	const cacheReadTokens = nonNegative(raw.cacheReadTokens)
	const rawRate = finiteNumber(raw.cacheHitRate)
	const cacheHitRate =
		rawRate !== undefined
			? Math.min(1, Math.max(0, rawRate))
			: inputTokens > 0
				? Math.min(1, cacheReadTokens / inputTokens)
				: 0
	const uncachedRaw = finiteNumber(raw.uncachedInputTokens)
	const uncachedInputTokens =
		uncachedRaw !== undefined && uncachedRaw >= 0 ? uncachedRaw : Math.max(0, inputTokens - cacheReadTokens)
	return { requests, inputTokens, cacheReadTokens, uncachedInputTokens, cacheHitRate }
}

function normalizeTransitions(raw: unknown): SessionTransitions {
	const record = isPlainRecord(raw) ? raw : {}
	return {
		demotions: nonNegative(record.demotions),
		merges: nonNegative(record.merges),
		localFolds: nonNegative(record.localFolds),
		llmFolds: nonNegative(record.llmFolds),
		offloads: nonNegative(record.offloads),
	}
}

/** Defensively normalize one `/session-status` value into a complete view model. */
export function normalizeSessionStatus(
	raw: unknown,
	fallbackSessionId = '',
): NormalizedSessionStatus {
	const record = isPlainRecord(raw) ? raw : {}
	const sessionId = trimmedString(record.sessionId) || fallbackSessionId
	const available = record.available !== false
	const tiers = isPlainRecord(record.tiers) ? (record.tiers as Record<string, SessionTierSummary>) : {}
	const segments = buildSegments(tiers, finiteNumber(record.total))
	const tiersTotal = segmentsTotal(segments)
	const rawTotal = finiteNumber(record.total)
	const total = rawTotal !== undefined && rawTotal >= 0 ? rawTotal : tiersTotal
	const capRaw = finiteNumber(record.cap)
	const cap = capRaw !== undefined && capRaw >= 0 ? capRaw : 0
	const overBudget =
		typeof record.overBudget === 'boolean'
			? record.overBudget
			: cap > 0 && total > cap
	const cache = normalizeCache(record.cache)
	const overrideRaw = trimmedString(record.overridePreset)
	const overridePreset = overrideRaw === '' ? null : overrideRaw
	const effectivePreset = trimmedString(record.effectivePreset) || overridePreset || 'ultra'
	const clampedFromRaw = trimmedString(record.clampedFrom)
	const clampedFrom = clampedFromRaw === '' ? null : clampedFromRaw
	const rawContextWindow = finiteNumber(record.modelContextWindow)
	const modelContextWindow = rawContextWindow !== undefined && rawContextWindow > 0 ? rawContextWindow : null
	const asOfRaw = finiteNumber(record.asOf)
	return {
		sessionId,
		available,
		asOf: asOfRaw !== undefined ? asOfRaw : null,
		total,
		cap,
		overBudget,
		segments,
		tiersTotal,
		transitions: normalizeTransitions(record.transitions),
		declined: declinedBreakdown(
			isPlainRecord(record.declined) ? (record.declined as Record<string, number>) : undefined,
		),
		saturated: booleanOr(record.saturated, false),
		cache,
		frozen: booleanOr(record.frozen, false),
		overridePreset,
		effectivePreset,
		clampedFrom,
		modelContextWindow,
		coreMemory: typeof record.coreMemory === 'string' ? record.coreMemory : '',
	}
}

/**
 * Derive the pill's primary visual state. With no data, an error wins over
 * loading; with data, frozen and over-budget take precedence over normal so
 * status is never conveyed by color alone.
 */
export function derivePillState(input: PillStateInput): PillState {
	if (input.view === null) {
		if (typeof input.error === 'string' && input.error.trim() !== '') return 'error'
		return 'loading'
	}
	if (!input.view.available) return 'unavailable'
	if (input.view.frozen) return 'frozen'
	if (input.view.overBudget) return 'over-budget'
	return 'normal'
}

export function isTempPresetValue(value: unknown): value is string {
	return typeof value === 'string' && TEMP_PRESET_VALUES.includes(value)
}

/** Selected value for the temporary preset `<select>` (empty = follow global). */
export function tempPresetSelectValue(view: Pick<NormalizedSessionStatus, 'overridePreset'> | null): string {
	const override = view?.overridePreset ?? null
	return isTempPresetValue(override) ? override : ''
}

/** i18n key for a known preset label, or null for unknown values. */
export function presetLabelKey(preset: string | null | undefined): string | null {
	const value = trimmedString(preset)
	if (value !== '' && KNOWN_PRESETS.includes(value)) return `preset.${value}.name`
	return null
}

export function coreMemoryPreview(text: unknown): CoreMemoryPreview {
	const value = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : ''
	const empty = value.trim() === ''
	if (empty) return { text: '', empty: true, lineCount: 0 }
	const lines = value.split('\n')
	let lineCount = 0
	for (const line of lines) {
		if (line.trim() !== '') lineCount += 1
	}
	return { text: value, empty: false, lineCount }
}

export interface PillFormSnapshotLike {
	status?: string
	value?: unknown
}

/**
 * Read an explicit `ui.showStatusPill` boolean from a configForms snapshot.
 * Returns undefined when the form is loading/unavailable or has no override.
 */
export function explicitShowStatusPill(snapshot: PillFormSnapshotLike | null | undefined): boolean | undefined {
	if (snapshot === null || snapshot === undefined || snapshot.status !== 'ready') return undefined
	const value = snapshot.value
	if (!isPlainRecord(value)) return undefined
	const ui = isPlainRecord(value.ui) ? value.ui : undefined
	if (ui !== undefined && typeof ui.showStatusPill === 'boolean') return ui.showStatusPill
	if (typeof value.showStatusPill === 'boolean') return value.showStatusPill
	return undefined
}

/**
 * Resolve `ui.showStatusPill` from the configForms fallback snapshot, then the
 * Host `/status` ui summary; anything unavailable defaults to visible.
 */
export function readShowStatusPill(
	snapshot: PillFormSnapshotLike | null | undefined,
	hostUiShow?: boolean | undefined,
): boolean {
	const explicit = explicitShowStatusPill(snapshot)
	if (explicit !== undefined) return explicit
	if (typeof hostUiShow === 'boolean') return hostUiShow
	return true
}

export interface RectLike {
	left: number
	top: number
	right: number
	bottom: number
	width: number
	height: number
}

export interface ViewportLike {
	width: number
	height: number
}

export interface PopoverPosition {
	top: number
	left: number
	placement: 'top' | 'bottom'
	maxHeight: number
}

export interface PopoverPositionOptions {
	margin?: number
	gap?: number
	maxHeight?: number
	minHeight?: number
}

function clamp(value: number, min: number, max: number): number {
	if (max < min) return min
	return Math.min(max, Math.max(min, value))
}

/**
 * Place a fixed popover above the anchor, flipping below when there is not
 * enough room, shifting horizontally within the viewport's safe margin, and
 * capping max-height to the available side.
 */
export function computePopoverPosition(
	anchor: RectLike,
	popover: { width: number; height: number },
	viewport: ViewportLike,
	options: PopoverPositionOptions = {},
): PopoverPosition {
	const margin = options.margin ?? 8
	const gap = options.gap ?? 10
	const baseMax = options.maxHeight ?? Math.min(480, Math.max(120, viewport.height * 0.6))
	const minHeight = options.minHeight ?? 0
	const maxWidth = Math.max(0, viewport.width - margin * 2)
	const width = Math.min(popover.width > 0 ? popover.width : maxWidth, maxWidth)
	const left = Math.round(clamp(anchor.left, margin, viewport.width - margin - width))
	const spaceAbove = Math.max(0, anchor.top - gap - margin)
	const spaceBelow = Math.max(0, viewport.height - anchor.bottom - gap - margin)
	const wanted = Math.min(popover.height > 0 ? popover.height : baseMax, baseMax)
	let placement: 'top' | 'bottom'
	if (spaceAbove >= wanted) placement = 'top'
	else if (spaceBelow >= wanted) placement = 'bottom'
	else placement = spaceAbove >= spaceBelow ? 'top' : 'bottom'
	const available = placement === 'top' ? spaceAbove : spaceBelow
	const maxHeight = Math.round(Math.max(minHeight, Math.min(baseMax, available)))
	const height = Math.min(popover.height > 0 ? popover.height : wanted, maxHeight)
	let top: number
	if (placement === 'top') {
		top = anchor.top - gap - height
	} else {
		top = anchor.bottom + gap
	}
	top = Math.round(clamp(top, margin, viewport.height - margin - height))
	return { top, left, placement, maxHeight }
}
