/**
 * Display formatters for the Core Attention DSH settings UI.
 *
 * Pure functions only: no DOM, no host services, no i18n dictionaries.
 *
 * @module @core-attention/dsh/client/format
 */

export interface WindowTokens {
	coreMemory: number
	heavy: number
	mid: number
	light: number
	work: number
}

type Translate = (key: string, params?: Record<string, unknown>) => string

/** Compact decimal token label, e.g. 90112 -> "90K", 8192 -> "8K", 1250000 -> "1.3M". */
export function formatTokens(tokens: number): string {
	if (typeof tokens !== 'number' || !Number.isFinite(tokens)) return '—'
	const value = Math.max(0, Math.round(tokens))
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
	if (value >= 1000) return `${Math.floor(value / 1000)}K`
	return String(value)
}

/** Locale-independent integer grouping, e.g. 90112 -> "90,112". */
export function formatInt(value: number): string {
	if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
	return new Intl.NumberFormat('en-US').format(Math.round(value))
}

/** Binary K display used in preset breakdowns (104 * 1024 -> "104K"). */
export function formatKibTokens(tokens: number): string {
	if (typeof tokens !== 'number' || !Number.isFinite(tokens)) return '—'
	return `${Math.max(0, Math.round(tokens / 1024))}K`
}

/** Preset card breakdown: "Core 8K · H 8K · M 8K · Work 64K". */
export function formatPresetBreakdown(window: WindowTokens): string {
	const parts = [
		`Core ${formatKibTokens(window.coreMemory)}`,
		`H ${formatKibTokens(window.heavy)}`,
		`M ${formatKibTokens(window.mid)}`,
	]
	if (window.light > 0) parts.push(`L ${formatKibTokens(window.light)}`)
	parts.push(`Work ${formatKibTokens(window.work)}`)
	return parts.join(' · ')
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** Human-readable byte size using binary units (1024): 2457600 -> "2.3 MB". */
export function formatBytes(bytes: number): string {
	if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
	if (bytes < 1024) return `${Math.round(bytes)} B`
	let value = bytes
	let unitIndex = 0
	while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
		value /= 1024
		unitIndex += 1
	}
	const text = value >= 100 ? value.toFixed(0) : value.toFixed(1)
	return `${text.replace(/\.0$/, '')} ${BYTE_UNITS[unitIndex]}`
}

/** Probe latency, e.g. 128 -> "128 ms". */
export function formatLatency(ms: number): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
	return `${Math.max(0, Math.round(ms))} ms`
}

function pad2(value: number): string {
	return String(value).padStart(2, '0')
}

/** Local wall-clock time HH:MM. */
export function formatClock(ms: number): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
	const date = new Date(ms)
	if (Number.isNaN(date.getTime())) return '—'
	return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** Local calendar date-time YYYY-MM-DD HH:MM. */
export function formatCalendarTime(ms: number): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
	const date = new Date(ms)
	if (Number.isNaN(date.getTime())) return '—'
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${formatClock(ms)}`
}

export function isSameLocalDay(a: number, b: number): boolean {
	if (!Number.isFinite(a) || !Number.isFinite(b)) return false
	const left = new Date(a)
	const right = new Date(b)
	return (
		left.getFullYear() === right.getFullYear() &&
		left.getMonth() === right.getMonth() &&
		left.getDate() === right.getDate()
	)
}

/** "今天 09:12" when the timestamp is today, otherwise a full local date-time. */
export function formatWhen(ms: number, now: number, t: Translate): string {
	if (isSameLocalDay(ms, now)) return t('time.today', { time: formatClock(ms) })
	return formatCalendarTime(ms)
}

/** Normalize a version string for display (strip whitespace, fallback dash). */
export function formatVersion(version: unknown): string {
	if (typeof version !== 'string') return '—'
	const trimmed = version.trim()
	return trimmed === '' ? '—' : trimmed
}
