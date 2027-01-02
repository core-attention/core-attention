/**
 * Pure-logic tests for the runtime status pill model (`dist/client/pill/pill-model.js`)
 * and the session-status/session-control Host API wrappers.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { API_PATHS, HostApiError, createHostApi } from '../dist/client/host-api.js'
import {
	SEGMENT_ORDER,
	TEMP_PRESET_VALUES,
	buildSegments,
	computePopoverPosition,
	coreMemoryPreview,
	declinedBreakdown,
	derivePillState,
	explicitShowStatusPill,
	formatCompactTokens,
	formatHitRate,
	formatUsageFull,
	formatUsageShort,
	isTempPresetValue,
	normalizeCache,
	normalizeSessionStatus,
	presetLabelKey,
	readShowStatusPill,
	segmentKindForTier,
	segmentsTotal,
	tempPresetSelectValue,
} from '../dist/client/pill/pill-model.js'

/* ---------- formatting ---------- */

test('compact token formatting covers K/M boundaries and invalid input', () => {
	assert.equal(formatCompactTokens(0), '0')
	assert.equal(formatCompactTokens(999), '999')
	assert.equal(formatCompactTokens(1000), '1K')
	assert.equal(formatCompactTokens(54120), '54K')
	assert.equal(formatCompactTokens(90112), '90K')
	assert.equal(formatCompactTokens(999999), '999K')
	assert.equal(formatCompactTokens(1_000_000), '1M')
	assert.equal(formatCompactTokens(1_240_000), '1.2M')
	assert.equal(formatCompactTokens(2_000_000), '2M')
	assert.equal(formatCompactTokens(Number.NaN), '—')
	assert.equal(formatCompactTokens(-5), '0')
	assert.equal(formatUsageShort(54120, 90112), '54K / 90K')
	assert.equal(formatUsageFull(54120, 90112), '54,120 / 90,112')
})

test('cache hit rate formatting handles missing samples, zeros and clamping', () => {
	assert.equal(formatHitRate(null), '—')
	assert.equal(formatHitRate(undefined), '—')
	assert.equal(formatHitRate({ requests: 0, inputTokens: 0, cacheReadTokens: 0, cacheHitRate: 0.9 }), '—')
	assert.equal(
		formatHitRate({ requests: 3, inputTokens: 54120, cacheReadTokens: 52700, cacheHitRate: 0.97412 }),
		'97.4%',
	)
	assert.equal(
		formatHitRate({ requests: 1, inputTokens: 100, cacheReadTokens: 0, cacheHitRate: 0 }),
		'0.0%',
	)
	assert.equal(
		formatHitRate({ requests: 1, inputTokens: 100, cacheReadTokens: 50, cacheHitRate: 1.4 }),
		'100.0%',
	)
	// Missing cacheHitRate falls back to cacheReadTokens / inputTokens.
	assert.equal(formatHitRate({ requests: 2, inputTokens: 1000, cacheReadTokens: 250 }), '25.0%')

	const cache = normalizeCache({
		requests: 3,
		inputTokens: 54120,
		cacheReadTokens: 52700,
		uncachedInputTokens: 1420,
		cacheHitRate: 0.97412,
	})
	assert.deepEqual(cache, {
		requests: 3,
		inputTokens: 54120,
		cacheReadTokens: 52700,
		uncachedInputTokens: 1420,
		cacheHitRate: 0.97412,
	})
	assert.equal(normalizeCache(null), null)
	const derived = normalizeCache({ requests: 1, inputTokens: 200, cacheReadTokens: 50 })
	assert.equal(derived.cacheHitRate, 0.25)
	assert.equal(derived.uncachedInputTokens, 150)
})

/* ---------- tier mapping ---------- */

test('tier kind mapping aggregates unknown kinds and normalizes aliases', () => {
	assert.equal(segmentKindForTier('system'), 'core')
	assert.equal(segmentKindForTier('core'), 'core')
	assert.equal(segmentKindForTier('coreMemory'), 'core')
	assert.equal(segmentKindForTier('core_memory'), 'core')
	assert.equal(segmentKindForTier('HEAVY'), 'heavy')
	assert.equal(segmentKindForTier('heavy'), 'heavy')
	assert.equal(segmentKindForTier('MID'), 'mid')
	assert.equal(segmentKindForTier('light'), 'light')
	assert.equal(segmentKindForTier('work'), 'work')
	assert.equal(segmentKindForTier('mystery-node'), 'other')
	assert.equal(segmentKindForTier(''), 'other')
	assert.deepEqual(SEGMENT_ORDER, ['core', 'heavy', 'mid', 'light', 'work', 'other'])
})

test('buildSegments maps actual tiers to ordered segments and hides zero buckets', () => {
	const segments = buildSegments(
		{
			system: { tokens: 4000, count: 2 },
			HEAVY: { tokens: 8192, count: 1 },
			heavy: { tokens: 1000, count: 1 },
			MID: { tokens: 8192, count: 1 },
			LIGHT: { tokens: 0, count: 0 },
			work: { tokens: 33736, count: 5 },
			'custom-node': { tokens: 2000, count: 1 },
			'other-node': { tokens: 1000, count: 1 },
		},
		56120,
	)
	assert.deepEqual(
		segments.map((segment) => [segment.kind, segment.tokens, segment.count]),
		[
			['core', 4000, 2],
			['heavy', 9192, 2],
			['mid', 8192, 1],
			['work', 33736, 5],
			['other', 3000, 2],
		],
	)
	assert.equal(segmentsTotal(segments), 58120)
	assert.equal(segments.some((segment) => segment.kind === 'light'), false)
	for (const segment of segments) {
		assert.ok(segment.percent > 0 && segment.percent < 100)
	}
	assert.ok(Math.abs(segments.reduce((sum, segment) => sum + segment.percent, 0) - 100) < 0.05)
	assert.deepEqual(buildSegments(undefined), [])
	assert.deepEqual(buildSegments({ LIGHT: { tokens: 0, count: 3 } }), [])
	// Malformed entries are ignored; a missing total falls back to the tier sum.
	const fallback = buildSegments({ MID: { tokens: 500, count: 1 }, bad: null, worse: { tokens: 'x' } })
	assert.deepEqual(fallback, [{ kind: 'mid', tokens: 500, count: 1, percent: 100 }])
})

/* ---------- declined / normalization ---------- */

test('declined totals prefer the aggregate key and normalize reason keys', () => {
	const withTotal = declinedBreakdown({ declined: 4, declined_no_growth: 3, 'declined_guard': 1 })
	assert.equal(withTotal.total, 4)
	assert.deepEqual(withTotal.reasons, [
		{ reason: 'no_growth', count: 3 },
		{ reason: 'guard', count: 1 },
	])
	assert.deepEqual(withTotal.top, { reason: 'no_growth', count: 3 })

	const reasonsOnly = declinedBreakdown({ declined_no_growth: 2, declined_guard: 3, rejected: 4 })
	assert.equal(reasonsOnly.total, 9)
	assert.deepEqual(reasonsOnly.top, { reason: 'rejected', count: 4 })

	const onlyAggregate = declinedBreakdown({ declined: 4 })
	assert.equal(onlyAggregate.total, 4)
	assert.deepEqual(onlyAggregate.reasons, [])
	assert.equal(onlyAggregate.top, null)
	assert.deepEqual(declinedBreakdown(null), { total: 0, reasons: [], top: null })
})

test('normalizeSessionStatus produces a complete view and handles unavailable/invalid data', () => {
	const fixture = {
		sessionId: 'sess_1',
		available: true,
		asOf: 1767153831000,
		total: 54120,
		cap: 90112,
		overBudget: false,
		tiers: {
			system: { tokens: 4000, count: 2 },
			HEAVY: { tokens: 8192, count: 1 },
			MID: { tokens: 8192, count: 1 },
			work: { tokens: 31736, count: 5 },
			mystery: { tokens: 2000, count: 1 },
		},
		transitions: { demotions: 1, merges: 0, localFolds: 2, llmFolds: 0, offloads: 1 },
		declined: { declined: 4, declined_no_growth: 3, declined_guard: 1 },
		saturated: false,
		cache: {
			requests: 3,
			inputTokens: 54120,
			cacheReadTokens: 52700,
			uncachedInputTokens: 1420,
			cacheHitRate: 0.97412,
		},
		frozen: true,
		overridePreset: 'long',
		effectivePreset: 'long',
		clampedFrom: 'ultra',
		modelContextWindow: 128000,
		coreMemory: '- fact one\n- fact two',
	}
	const view = normalizeSessionStatus(fixture, 'fallback')
	assert.equal(view.sessionId, 'sess_1')
	assert.equal(view.available, true)
	assert.equal(view.asOf, 1767153831000)
	assert.equal(view.total, 54120)
	assert.equal(view.cap, 90112)
	assert.equal(view.overBudget, false)
	assert.equal(view.frozen, true)
	assert.equal(view.saturated, false)
	assert.equal(view.overridePreset, 'long')
	assert.equal(view.effectivePreset, 'long')
	assert.equal(view.clampedFrom, 'ultra')
	assert.equal(view.modelContextWindow, 128000)
	assert.equal(view.coreMemory, '- fact one\n- fact two')
	assert.equal(view.segments.length, 5)
	assert.equal(segmentsTotal(view.segments), 54120)
	assert.deepEqual(view.transitions, { demotions: 1, merges: 0, localFolds: 2, llmFolds: 0, offloads: 1 })
	assert.equal(view.declined.total, 4)
	assert.equal(view.cache.cacheHitRate, 0.97412)
	assert.equal(view.tiersTotal, 54120)

	const unavailable = normalizeSessionStatus({ sessionId: 'gone', available: false }, 'gone')
	assert.equal(unavailable.available, false)
	assert.equal(unavailable.total, 0)
	assert.equal(unavailable.cap, 0)
	assert.deepEqual(unavailable.segments, [])
	assert.equal(unavailable.frozen, false)
	assert.equal(unavailable.overridePreset, null)
	assert.equal(unavailable.effectivePreset, 'ultra')
	assert.equal(unavailable.clampedFrom, null)
	assert.equal(unavailable.modelContextWindow, null)
	assert.equal(unavailable.coreMemory, '')

	const invalid = normalizeSessionStatus(
		{
			sessionId: 'bad',
			total: Number.NaN,
			cap: -5,
			tiers: { MID: { tokens: -1, count: NaN }, work: { tokens: 300, count: 1 } },
			declined: { declined: 'many', declined_x: -2 },
			transitions: { demotions: 'one' },
			cache: { requests: -1, cacheHitRate: 4 },
		},
		'fallback',
	)
	assert.equal(invalid.sessionId, 'bad')
	assert.equal(invalid.total, 300)
	assert.equal(invalid.cap, 0)
	assert.equal(invalid.overBudget, false)
	assert.equal(invalid.segments.length, 1)
	assert.equal(invalid.segments[0].kind, 'work')
	assert.equal(invalid.declined.total, 0)
	assert.deepEqual(invalid.transitions, { demotions: 0, merges: 0, localFolds: 0, llmFolds: 0, offloads: 0 })
	assert.equal(formatHitRate(invalid.cache), '—')

	const derivedOver = normalizeSessionStatus({ sessionId: 'o', total: 1000, cap: 900, tiers: {} })
	assert.equal(derivedOver.overBudget, true)
})

/* ---------- state derivation / presets ---------- */

test('derivePillState prioritizes unavailable, frozen, over-budget, error and loading', () => {
	const base = normalizeSessionStatus({
		sessionId: 's',
		total: 10,
		cap: 100,
		tiers: {},
		frozen: false,
		overBudget: false,
		available: true,
	})
	assert.equal(derivePillState({ view: base }), 'normal')
	assert.equal(derivePillState({ view: { ...base, overBudget: true } }), 'over-budget')
	assert.equal(derivePillState({ view: { ...base, frozen: true } }), 'frozen')
	assert.equal(derivePillState({ view: { ...base, frozen: true, overBudget: true } }), 'frozen')
	assert.equal(derivePillState({ view: { ...base, available: false } }), 'unavailable')
	assert.equal(derivePillState({ view: null }), 'loading')
	assert.equal(derivePillState({ view: null, loading: true }), 'loading')
	assert.equal(derivePillState({ view: null, error: 'boom' }), 'error')
	// With last-good data, errors keep the data-derived state.
	assert.equal(derivePillState({ view: base, error: 'boom' }), 'normal')
})

test('temporary preset helpers validate allowed values and fall back to follow-global', () => {
	assert.deepEqual(TEMP_PRESET_VALUES, ['tight', 'fusion', 'long', 'ultra'])
	assert.equal(isTempPresetValue('tight'), true)
	assert.equal(isTempPresetValue('fusion'), true)
	assert.equal(isTempPresetValue('observe'), false)
	assert.equal(isTempPresetValue(null), false)
	assert.equal(tempPresetSelectValue({ overridePreset: 'tight' }), 'tight')
	assert.equal(tempPresetSelectValue({ overridePreset: 'ultra' }), 'ultra')
	assert.equal(tempPresetSelectValue({ overridePreset: 'fusion' }), 'fusion')
	assert.equal(tempPresetSelectValue({ overridePreset: 'observe' }), '')
	assert.equal(tempPresetSelectValue({ overridePreset: null }), '')
	assert.equal(tempPresetSelectValue(null), '')
	assert.equal(presetLabelKey('tight'), 'preset.tight.name')
	assert.equal(presetLabelKey('fusion'), 'preset.fusion.name')
	assert.equal(presetLabelKey('observe'), null)
	assert.equal(presetLabelKey(''), null)
})

/* ---------- core memory / visibility ---------- */

test('coreMemoryPreview normalizes line endings and detects empty content', () => {
	assert.deepEqual(coreMemoryPreview(''), { text: '', empty: true, lineCount: 0 })
	assert.deepEqual(coreMemoryPreview('   \n  '), { text: '', empty: true, lineCount: 0 })
	const preview = coreMemoryPreview('- one\r\n- two\r\n\r\n- three')
	assert.equal(preview.empty, false)
	assert.equal(preview.text, '- one\n- two\n\n- three')
	assert.equal(preview.lineCount, 3)
	assert.equal(coreMemoryPreview(null).empty, true)
})

test('showStatusPill resolution prefers explicit config then host status then default on', () => {
	assert.equal(explicitShowStatusPill({ status: 'ready', value: { ui: { showStatusPill: false } } }), false)
	assert.equal(explicitShowStatusPill({ status: 'ready', value: { ui: { showStatusPill: true } } }), true)
	assert.equal(explicitShowStatusPill({ status: 'ready', value: { showStatusPill: false } }), false)
	assert.equal(explicitShowStatusPill({ status: 'ready', value: {} }), undefined)
	assert.equal(explicitShowStatusPill({ status: 'loading' }), undefined)
	assert.equal(explicitShowStatusPill({ status: 'unavailable' }), undefined)

	assert.equal(readShowStatusPill({ status: 'ready', value: { ui: { showStatusPill: false } } }, true), false)
	assert.equal(readShowStatusPill({ status: 'ready', value: { ui: { showStatusPill: true } } }, false), true)
	assert.equal(readShowStatusPill({ status: 'loading' }, false), false)
	assert.equal(readShowStatusPill({ status: 'unavailable' }, true), true)
	assert.equal(readShowStatusPill({ status: 'unavailable' }, undefined), true)
	assert.equal(readShowStatusPill(undefined, false), false)
	assert.equal(readShowStatusPill(undefined, undefined), true)
})

/* ---------- popover placement ---------- */

const anchorRect = (left, top, width = 150, height = 28) => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
	width,
	height,
})

test('computePopoverPosition anchors above, flips below, clamps horizontally and caps height', () => {
	const viewport = { width: 1280, height: 800 }
	const anchor = anchorRect(100, 700)
	const above = computePopoverPosition(anchor, { width: 360, height: 320 }, viewport)
	assert.equal(above.placement, 'top')
	assert.equal(above.left, 100)
	assert.equal(above.maxHeight <= 480, true)
	assert.equal(above.top + 320 <= anchor.top, true)
	assert.equal(above.top >= 8, true)

	const topAnchor = anchorRect(100, 40)
	const below = computePopoverPosition(topAnchor, { width: 360, height: 320 }, viewport)
	assert.equal(below.placement, 'bottom')
	assert.equal(below.top, topAnchor.bottom + 10)
	assert.equal(below.maxHeight <= 480, true)

	const rightAnchor = anchorRect(1200, 700)
	const shifted = computePopoverPosition(rightAnchor, { width: 360, height: 320 }, viewport)
	assert.equal(shifted.left, 1280 - 8 - 360)

	const leftAnchor = anchorRect(2, 700)
	const clampedLeft = computePopoverPosition(leftAnchor, { width: 360, height: 320 }, viewport)
	assert.equal(clampedLeft.left, 8)

	const mobile = computePopoverPosition(anchorRect(10, 760), { width: 374, height: 320 }, {
		width: 390,
		height: 844,
	})
	assert.equal(mobile.left, 8)
	assert.equal(mobile.left + 374 <= 390 - 8, true)
	assert.equal(mobile.top >= 8, true)
	assert.equal(mobile.maxHeight > 0, true)

	// When neither side fits the full popup, cap maxHeight to the larger side.
	const tight = computePopoverPosition(anchorRect(100, 300), { width: 360, height: 480 }, {
		width: 800,
		height: 560,
	}, { maxHeight: 480, gap: 10, margin: 8 })
	assert.ok(tight.maxHeight > 0 && tight.maxHeight <= 480)
	assert.equal(tight.placement, 'top')
	assert.ok(tight.top >= 8)
})

/* ---------- host API ---------- */

function jsonResponse(value, status = 200) {
	return {
		status,
		ok: status >= 200 && status < 300,
		async text() {
			return JSON.stringify(value)
		},
	}
}

test('host API sessionStatus and sessionControl post the expected contracts', async () => {
	const calls = []
	const api = createHostApi({
		fetchImpl: async (path, init) => {
			calls.push({ path, init, body: JSON.parse(init.body) })
			if (path === API_PATHS.sessionStatus) {
				return jsonResponse({
					ok: true,
					value: { sessionId: 's1', available: true, total: 10, cap: 100, tiers: {} },
				})
			}
			if (path === API_PATHS.sessionControl) {
				const body = JSON.parse(init.body)
				return jsonResponse({
					ok: true,
					value: {
						sessionId: body.sessionId,
						available: true,
						frozen: body.action === 'freeze',
						overridePreset: body.action === 'set-preset' ? body.preset : null,
						effectivePreset: body.action === 'set-preset' ? body.preset : 'fusion',
					},
				})
			}
			return jsonResponse({ ok: false, error: { code: 'not-found', message: 'nope' } }, 404)
		},
	})

	const status = await api.sessionStatus(' s1 ')
	assert.equal(status.sessionId, 's1')
	assert.equal(status.available, true)
	assert.equal(calls[0].path, '/api/core-attention/session-status')
	assert.equal(calls[0].init.method, 'POST')
	assert.deepEqual(calls[0].body, { sessionId: 's1' })

	const frozen = await api.sessionControl({ sessionId: 's1', action: 'freeze' })
	assert.equal(frozen.frozen, true)
	assert.equal(calls[1].path, '/api/core-attention/session-control')
	assert.deepEqual(calls[1].body, { sessionId: 's1', action: 'freeze' })

	await api.sessionControl({ sessionId: 's1', action: 'unfreeze', preset: 'tight' })
	assert.deepEqual(calls[2].body, { sessionId: 's1', action: 'unfreeze' })

	const preset = await api.sessionControl({ sessionId: 's1', action: 'set-preset', preset: ' ultra ' })
	assert.equal(preset.overridePreset, 'ultra')
	assert.equal(preset.effectivePreset, 'ultra')
	assert.deepEqual(calls[3].body, { sessionId: 's1', action: 'set-preset', preset: 'ultra' })

	await api.sessionControl({ sessionId: 's1', action: 'clear-preset', preset: 'tight' })
	assert.deepEqual(calls[4].body, { sessionId: 's1', action: 'clear-preset' })

	// Unavailable sessions resolve with available:false.
	const unavailableApi = createHostApi({
		fetchImpl: async () =>
			jsonResponse({ ok: true, value: { sessionId: 'gone', available: false } }),
	})
	const gone = await unavailableApi.sessionStatus('gone')
	assert.deepEqual(gone, { sessionId: 'gone', available: false })
})

test('host API session wrappers validate sessionId and propagate control errors', async () => {
	let fetchCalls = 0
	const api = createHostApi({
		fetchImpl: async (path) => {
			fetchCalls += 1
			if (path === API_PATHS.sessionControl) {
				return jsonResponse(
					{ ok: false, error: { code: 'session-not-found', message: 'not active' } },
					404,
				)
			}
			return jsonResponse({ ok: false, error: { code: 'invalid-preset', message: 'bad preset' } }, 400)
		},
	})

	await assert.rejects(
		() => api.sessionStatus('   '),
		(error) => error instanceof HostApiError && error.code === 'invalid-request',
	)
	await assert.rejects(
		() => api.sessionControl({ sessionId: '', action: 'freeze' }),
		(error) => error instanceof HostApiError && error.code === 'invalid-request',
	)
	assert.equal(fetchCalls, 0)

	await assert.rejects(
		() => api.sessionControl({ sessionId: 'gone', action: 'freeze' }),
		(error) =>
			error instanceof HostApiError &&
			error.code === 'session-not-found' &&
			error.status === 404 &&
			error.message === 'not active',
	)
	await assert.rejects(
		() => api.sessionStatus('s1'),
		(error) => error instanceof HostApiError && error.code === 'invalid-preset' && error.status === 400,
	)

	// External abort cancels an in-flight session-status request.
	const controller = new AbortController()
	const abortable = createHostApi({
		timeoutMs: 5000,
		fetchImpl: async (_path, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener('abort', () => {
					const error = new Error('aborted')
					error.name = 'AbortError'
					reject(error)
				})
			}),
	})
	const pending = abortable.sessionStatus('s1', { signal: controller.signal })
	controller.abort()
	await assert.rejects(
		() => pending,
		(error) => error instanceof HostApiError && error.code === 'aborted',
	)
})
