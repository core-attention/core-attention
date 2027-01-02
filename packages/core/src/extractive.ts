/**
 * Deterministic extractive compression and the tier vocabulary of the pyramid.
 *
 * @module @core-attention/core/extractive
 */

import type { Tier } from './protocol.js'
import { estimateTokens } from './text.js'

// ------------------------------------------------------------------- tiers

/** Tier labels, cheapest/youngest first. */
export const TIERS: readonly Tier[] = Object.freeze(['LIGHT', 'MID', 'HEAVY'])

/**
 * Header written into every tier checkpoint's text so tier identity is
 * recoverable from the session log alone.
 */
export const TIER_TAG: Readonly<Record<Tier, string>> = Object.freeze({
	LIGHT: '== RECENT HISTORY — light summary ==',
	MID: '== OLDER HISTORY — medium summary ==',
	HEAVY: '== OLDEST HISTORY — dense gist ==',
})

/** LOD guide per tier. */
export const TIER_GUIDE: Readonly<Record<Tier, string>> = Object.freeze({
	LIGHT:
		'keep nearly all facts, decisions and identifiers; compress verbose tool output bodies to their conclusions; keep code names, file paths, numbers, error codes and their context.',
	MID:
		'one dense bullet per work unit; keep every decision and its reason, every constraint, every numeric value/threshold, file path, ID and error code.',
	HEAVY:
		"compact note lines like 'stage/file - what happened - key facts/IDs'. Each unique threshold, ID, path, error code and decision MUST still appear verbatim once.",
})

/** Read the tier of a checkpoint's text, or null when untagged. */
export function tierOfText(text: string | null | undefined): Tier | null {
	if (!text) return null
	for (const tier of TIERS) if (text.includes(TIER_TAG[tier])) return tier
	return null
}

/** Prefix a summary body with its tier header (idempotent). */
export function tagTier(tier: Tier, body: string): string {
	if (tierOfText(body) === tier) return body
	return `${TIER_TAG[tier]}\n${body}`
}

// ------------------------------------------------------ extractive folding

const NEEDLE_LINE = /\d|E-\d|[A-Za-z]+[_.]\w+\/|node_\d+|day_\d+|trc-|dup-|ms\b|MB\b/
const HEXISH = /0x[0-9a-fA-F]+|trc-[0-9a-fA-F]+|[0-9a-fA-F]{8,}/g
const DIGITS = /\d+/g

/** Machine-generated line heuristic: JSON-ish or heavily quoted. */
export function isLogLike(line: string): boolean {
	const s = line.replace(/^\s+/, '')
	return line.length > 60 && (s.startsWith('{') || line.includes('"ts"') || (line.match(/"/g) ?? []).length >= 6)
}

/** Digit/hex-stripped shape of a line. */
export function templateKey(line: string): string {
	return line.replace(HEXISH, 'H').replace(DIGITS, 'N')
}

/** Priority of a group: needle-carrying beats long beats everything else. */
function groupPriority(raws: readonly string[]): number {
	let bestScore = -1
	let best = ''
	for (const line of raws) {
		const score = (line.match(new RegExp(NEEDLE_LINE.source, 'g')) ?? []).length
		if (score > bestScore) {
			bestScore = score
			best = line
		}
	}
	if (NEEDLE_LINE.test(best)) return 2
	return best.length > 40 ? 1 : 0
}

export interface ExtractiveFoldResult {
	text: string
	tokens: number
	logFraction: number
	groups: number
	keptLines: number
	droppedLines: number
}

/**
 * Fold repetitive machine output into distinct templates plus occurrence counts,
 * keeping the first and last raw example of each template so numeric extremes
 * survive. Prose lines are only deduplicated exactly.
 */
export function extractiveFold(text: string | null | undefined, capTokens: number): ExtractiveFoldResult {
	const lines: string[] = []
	let loglikeTokens = 0
	let totalTokens = 0
	for (const raw of String(text ?? '').split('\n')) {
		const line = raw.trim()
		if (!line) continue
		lines.push(line)
		const t = estimateTokens(line)
		totalTokens += t
		if (isLogLike(line)) loglikeTokens += t
	}
	if (lines.length === 0) {
		return { text: '', tokens: 0, logFraction: 0, groups: 0, keptLines: 0, droppedLines: 0 }
	}

	const groups = new Map<string, string[]>()
	const firstSeen = new Map<string, number>()
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]
		const key = isLogLike(line) ? templateKey(line) : line
		if (!firstSeen.has(key)) firstSeen.set(key, i)
		const bucket = groups.get(key)
		if (bucket) bucket.push(line)
		else groups.set(key, [line])
	}

	const ranked = [...groups.entries()].sort((a, b) => {
		const pa = groupPriority(a[1])
		const pb = groupPriority(b[1])
		if (pa !== pb) return pb - pa
		if (a[1].length !== b[1].length) return b[1].length - a[1].length
		return (firstSeen.get(a[0]) ?? 0) - (firstSeen.get(b[0]) ?? 0)
	})

	const selected: [number, string][] = []
	let acc = 0
	for (const [key, raws] of ranked) {
		const keep = [raws[0]]
		if (raws.length > 1 && raws[raws.length - 1] !== raws[0]) keep.push(raws[raws.length - 1])
		let block = keep.join('\n')
		if (raws.length > 1) block += `  (x${raws.length} same-shape)`
		const t = estimateTokens(block)
		if (selected.length > 0 && acc + t > capTokens) break
		selected.push([firstSeen.get(key) ?? 0, block])
		acc += t
	}
	selected.sort((a, b) => a[0] - b[0])

	return {
		text: selected.map(([, block]) => block).join('\n'),
		tokens: acc,
		logFraction: totalTokens ? loglikeTokens / totalTokens : 0,
		groups: groups.size,
		keptLines: selected.length,
		droppedLines: Math.max(0, lines.length - selected.length),
	}
}

const FACT_ANCHOR_HINT =
	/\b(invariant|constraint|decision|must|never|always|threshold|error|failed|exception|timeout|port|http|https|sha256|seq)\b/i

/**
 * Extract compact, deduplicated verbatim fact anchors (identifiers, numeric thresholds,
 * error codes, paths, constraints) from raw log event texts to ground tier merges
 * against original verbatim facts rather than relying solely on prior summaries.
 */
export function extractFactAnchors(texts: readonly string[], maxTokens = 512): string {
	if (!Array.isArray(texts) || texts.length === 0 || maxTokens <= 0) return ''
	const seen = new Set<string>()
	const candidates: { order: number; priority: number; line: string }[] = []
	let order = 0

	for (const chunk of texts) {
		if (typeof chunk !== 'string' || !chunk) continue
		for (const raw of chunk.split('\n')) {
			const line = raw.trim()
			if (!line || line.length < 4) continue
			if (tierOfText(line) !== null) continue
			if (seen.has(line)) continue
			const hasNeedle = NEEDLE_LINE.test(line)
			const hasHint = FACT_ANCHOR_HINT.test(line)
			if (!hasNeedle && !hasHint) continue
			seen.add(line)
			const priority = (hasNeedle ? 2 : 0) + (hasHint ? 1 : 0)
			candidates.push({ order, priority, line })
			order += 1
		}
	}

	if (candidates.length === 0) return ''
	candidates.sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.order - b.order))

	const kept: { order: number; line: string }[] = []
	let acc = 0
	for (const item of candidates) {
		const clipped = item.line.length > 260 ? `${item.line.slice(0, 257)}...` : item.line
		const cost = estimateTokens(clipped)
		if (kept.length > 0 && acc + cost > maxTokens) continue
		kept.push({ order: item.order, line: clipped })
		acc += cost
		if (acc >= maxTokens) break
	}

	kept.sort((a, b) => a.order - b.order)
	return kept.map((item) => item.line).join('\n')
}

// ------------------------------------------------- embedding distillation

const DISTILL_HEAD_CHARS = 240
const DISTILL_TAIL_CHARS = 240
const DISTILL_MAX_LINE_CHARS = 360

const DISTILL_SIGNAL = new RegExp(
	[
		'\\b(error|exception|failed|failure|fatal|panic|crash|postmortem|warning|warn|warned)\\b',
		'\\b(timeout|timed out|denied|refused|oom|corrupt|invalid|mismatch|deadlock|retry)\\b',
		'\\b(cause|root cause|conclusion|summary|decision|invariant|constraint|fix|fixed|resolved)\\b',
		'\\b(note|todo|fixme|known issue)\\b',
		'错误|异常|失败|警告|根因|结论|决策|约束|修复|超时',
		'Postmortem',
	].join('|'),
	'i',
)

const DISTILL_STRUCTURAL = /^(#{1,6}\s|-{3,}|={3,}|\*{3,}|\[[A-Z][^\]]+\]|Stage\s+\d|Chapter\s+\d|\d+\.\s)/

function clipDistillLine(line: string, maxChars: number): string {
	if (line.length <= maxChars) return line
	if (maxChars <= 1) return line.slice(0, Math.max(0, maxChars))
	return `${line.slice(0, Math.max(0, maxChars - 1))}…`
}

/**
 * Distill oversized text to at most `maxChars` characters while keeping rare,
 * prose, structural, and diagnostic signals (the "needles" of a long output).
 *
 * Short text (`text.length <= maxChars`) is returned verbatim; oversized text
 * keeps a compact head slice plus a compact tail slice and the highest-scoring
 * unique representative lines in their original document order. Deterministic
 * and allocation-bounded: zero randomness, zero I/O.
 */
export function distillForEmbedding(text: string | null | undefined, maxChars = 4096): string {
	if (!text) return ''
	const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 4096
	if (text.length <= limit) return text
	if (limit === 0) return ''

	const rawLines = text.split(/\r?\n/)
	const lines: string[] = []
	const linePositions: number[] = []
	let cursor = 0
	for (const raw of rawLines) {
		const trimmed = raw.trim()
		if (trimmed) {
			lines.push(trimmed)
			linePositions.push(cursor)
		}
		cursor += raw.length + 1
	}

	const headBudget = Math.min(DISTILL_HEAD_CHARS, Math.floor(limit * 0.25))
	const tailBudget = Math.min(DISTILL_TAIL_CHARS, Math.floor(limit * 0.25))
	const head = clipDistillLine(text.slice(0, headBudget), headBudget)
	let tailStart = Math.max(head.length, text.length - tailBudget)
	if (tailStart < text.length && /[\uD800-\uDBFF]/.test(text[tailStart - 1] ?? '')) tailStart += 1
	let tail = text.slice(tailStart).trim()
	const maxTailChars = Math.max(0, limit - head.length - 1)
	if (tail.length > maxTailChars) tail = tail.slice(tail.length - maxTailChars)
	if (tail === head) tail = ''

	// Group lines by template key; count frequencies and retain one representative.
	const groups = new Map<string, { count: number; firstIndex: number; representative: string }>()
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]
		const key = isLogLike(line)
			? `${templateKey(line)}::${Math.min(6, Math.floor(line.length / 40))}`
			: line
		const existing = groups.get(key)
		if (existing) {
			existing.count += 1
			if (DISTILL_SIGNAL.test(line) && !DISTILL_SIGNAL.test(existing.representative)) {
				existing.representative = line
			}
		} else {
			groups.set(key, { count: 1, firstIndex: i, representative: line })
		}
	}

	const candidates: { position: number; line: string; score: number }[] = []
	for (const group of groups.values()) {
		const line = group.representative
		const rarity = 1 / group.count
		const prose = isLogLike(line) ? 0 : 1
		const signalCount = (line.match(new RegExp(DISTILL_SIGNAL.source, 'gi')) ?? []).length
		const needle = NEEDLE_LINE.test(line) ? 1 : 0
		const structural = DISTILL_STRUCTURAL.test(line) ? 1 : 0
		const lengthBonus = Math.min(0.35, line.length / 600)
		const firstBonus = group.firstIndex === 0 || group.firstIndex === lines.length - 1 ? 0.2 : 0
		const score =
			rarity * 4 +
			prose * 3 +
			signalCount * 2.5 +
			needle * 0.6 +
			structural * 0.8 +
			lengthBonus +
			firstBonus
		candidates.push({ position: linePositions[group.firstIndex] ?? group.firstIndex, line, score })
	}

	const ranked = [...candidates].sort((a, b) => b.score - a.score || a.position - b.position)

	// Account head + tail first so middle picks can never push them out.
	let used = head.length
	if (tail) used += 1 + tail.length

	const chosen: { position: number; line: string }[] = []
	const seen = new Set<string>()
	for (const candidate of ranked) {
		if (chosen.length >= 512) break
		const line = candidate.line
		if (seen.has(line)) continue
		if (head.includes(line) || (tail && tail.includes(line))) continue
		const remaining = limit - used - 1 // one newline separator
		if (remaining <= 0) break
		const clipped = clipDistillLine(line, Math.min(DISTILL_MAX_LINE_CHARS, remaining))
		if (!clipped) continue
		if (clipped.length > remaining) continue
		seen.add(line)
		chosen.push({ position: candidate.position, line: clipped })
		used += 1 + clipped.length
	}

	chosen.sort((a, b) => a.position - b.position)
	const outputParts = [head, ...chosen.map((item) => item.line)]
	if (tail) outputParts.push(tail)
	const output = outputParts.join('\n')
	return output.length <= limit ? output : output.slice(0, limit)
}
