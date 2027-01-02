/**
 * Semantic summary anchoring helpers shared by the DSH engine summarize path.
 * Pure and offline-testable.
 *
 * @module @core-attention/dsh/semantic-summary
 */

import type { SemanticAnchor } from '@core-attention/core'

/** Exact label line placed at the start of a semantic summary body. */
export function semanticLabel(semantic: SemanticAnchor | null | undefined): string {
	if (!semantic) return ''
	const title = String(semantic.title ?? '')
		.replace(/\s+/g, ' ')
		.trim()
	if (!title) return ''
	const kind = semantic.kind === 'chapter' ? 'CHAPTER' : 'SECTION'
	return `[${kind} ${title}]`
}

/** Grounding message appended to LLM summarization input for a semantic span. */
export function buildSemanticGroundingText(semantic: SemanticAnchor): string {
	const label = semanticLabel(semantic)
	const kind = semantic.kind === 'chapter' ? 'chapter' : 'section'
	const lines = [
		`[SEMANTIC BOUNDARY — completed task ${kind}: ${semantic.title}]`,
		semantic.outcome ? `Outcome: ${semantic.outcome}` : 'Outcome: (none recorded)',
		'Preserve the outcome conclusions plus exact identifiers, paths, numeric thresholds, decisions, and constraints in the summary.',
	]
	if (label) lines.push(`Start the summary body with the exact label line: ${label}`)
	return lines.join('\n')
}

/** Prepend the semantic label to a summary body if not already present. */
export function prefixSemanticLabel(body: string, semantic: SemanticAnchor | null | undefined): string {
	const label = semanticLabel(semantic)
	if (!label) return body
	if (!body) return label
	if (body.includes(label)) return body
	return `${label}\n${body}`
}
