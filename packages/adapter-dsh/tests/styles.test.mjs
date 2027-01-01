/**
 * Regression checks for CLIENT_CSS: zero-specificity form resets so
 * class-level button/link colors win, and unified light/dark tier palette
 * tokens reused across settings preview, legend, pill minibar and popover.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CLIENT_CSS, STYLE_ELEMENT_ATTRIBUTE, STYLE_ELEMENT_ID } from '../dist/client/styles.js'

test('form resets use zero-specificity :where so component colors win', () => {
	assert.match(CLIENT_CSS, /\.ca-root :where\(button, input, select, textarea\)\s*\{/)
	assert.match(CLIENT_CSS, /\.ca-pill-root :where\(button, select\)\s*\{/)
	assert.doesNotMatch(CLIENT_CSS, /\.ca-root button,\s*\.ca-root input/)
	assert.doesNotMatch(CLIENT_CSS, /\.ca-pill-root button,\s*\.ca-pill-root select/)
})

test('primary button foreground is not overridden by the form reset', () => {
	const resetIndex = CLIENT_CSS.indexOf('.ca-root :where(button, input, select, textarea)')
	const primaryIndex = CLIENT_CSS.indexOf('.ca-btn-primary {')
	assert.ok(resetIndex >= 0 && primaryIndex > resetIndex)
	assert.ok(CLIENT_CSS.includes('color: var(--dsw-alias-label-primary-foreground)'))
})

test('tier palette defines graphite memory tiers and blue Work for light and dark', () => {
	assert.ok(CLIENT_CSS.includes('--ca-tier-heavy: #374151'))
	assert.ok(CLIENT_CSS.includes('--ca-tier-mid: #6b7280'))
	assert.ok(CLIENT_CSS.includes('--ca-tier-light: #d1d5db'))
	assert.ok(CLIENT_CSS.includes('--ca-tier-work: #3b82f6'))
	assert.ok(CLIENT_CSS.includes('body[data-ds-dark-theme] .ca-root'))
	assert.ok(CLIENT_CSS.includes('--ca-tier-work: #60a5fa'))
	for (const kind of ['core', 'heavy', 'mid', 'light', 'work', 'other']) {
		assert.ok(CLIENT_CSS.includes(`var(--ca-tier-${kind})`), `missing consumer for ${kind}`)
	}
	for (const selector of [
		'.ca-window-seg.core',
		'.ca-legend-dot.core',
		'.ca-pill-seg.is-core',
		'.ca-pop-seg.is-core',
		'.ca-legend-dot.is-core',
	]) {
		assert.ok(CLIENT_CSS.includes(selector), `missing tier selector ${selector}`)
	}
})

test('style mount attributes stay stable', () => {
	assert.equal(STYLE_ELEMENT_ATTRIBUTE, 'data-core-attention')
	assert.equal(STYLE_ELEMENT_ID, 'core-attention-styles')
})
