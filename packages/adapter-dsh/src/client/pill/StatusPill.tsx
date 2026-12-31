/**
 * Compact composer-dock status pill: mini stacked usage bar, `total / cap ·
 * cache hit` numbers, and non-color-only over-budget / frozen / failure states.
 */
import type { ReactNode, RefObject } from 'react'
import { WarnIcon } from '../components/controls.js'
import { formatInt } from '../format.js'
import type { Translate } from '../i18n.js'
import { PauseIcon, RetryIcon } from './icons.js'
import {
	derivePillState,
	formatHitRate,
	formatUsageFull,
	formatUsageShort,
	presetLabelKey,
} from './pill-model.js'
import type { NormalizedSessionStatus, PillState } from './pill-model.js'
import type { SessionStatusError } from './useSessionStatus.js'

export interface StatusPillProps {
	view: NormalizedSessionStatus | null
	loading: boolean
	error: SessionStatusError | null
	open: boolean
	popoverId: string
	anchorRef: RefObject<HTMLDivElement | null>
	buttonRef: RefObject<HTMLButtonElement | null>
	t: Translate
	onToggle: () => void
	onRetry: () => void
}

function accessibleName(
	t: Translate,
	state: PillState,
	view: NormalizedSessionStatus | null,
): string {
	if (view === null) {
		return state === 'error' ? t('pill.aria.error') : t('pill.aria.loading')
	}
	if (!view.available) return t('pill.aria.unavailable')
	const base = t('pill.aria.normal', {
		usage: formatUsageShort(view.total, view.cap),
		rate: formatHitRate(view.cache),
	})
	const extras: string[] = []
	if (view.frozen) extras.push(t('pill.frozen'))
	if (view.overBudget) extras.push(t('pill.overBudget'))
	if (extras.length === 0) return base
	return `${base} (${extras.join(' · ')})`
}

function tooltipFor(
	t: Translate,
	state: PillState,
	view: NormalizedSessionStatus | null,
	hasError: boolean,
): string {
	if (view === null) {
		if (state === 'error') return t('pill.title.error')
		return t('pill.title.loading')
	}
	if (!view.available) return t('pill.title.unavailable')
	const parts: string[] = []
	parts.push(
		t('pill.title.usage', {
			usage: formatUsageFull(view.total, view.cap),
			rate: formatHitRate(view.cache),
		}),
	)
	const requests = view.cache?.requests ?? 0
	if (requests > 0) parts.push(t('pill.title.requests', { count: formatInt(requests) }))
	if (view.overridePreset !== null) {
		const presetKey = presetLabelKey(view.overridePreset)
		const label = presetKey !== null ? t(presetKey) : view.overridePreset
		parts.push(t('pill.title.overridePreset', { preset: label }))
	}
	if (view.frozen) parts.push(t('pill.title.frozen'))
	if (view.overBudget) parts.push(t('pill.title.overBudget'))
	if (hasError) parts.push(t('pill.title.stale'))
	return parts.join(' · ')
}

export function StatusPill({
	view,
	loading,
	error,
	open,
	popoverId,
	anchorRef,
	buttonRef,
	t,
	onToggle,
	onRetry,
}: StatusPillProps): ReactNode {
	const state = derivePillState({ view, loading, error: error?.message ?? null })
	const hasError = error !== null
	const available = view !== null && view.available
	const segments = available ? view.segments : []
	const ariaLabel = accessibleName(t, state, view)
	const tooltip = tooltipFor(t, state, view, hasError)

	return (
		<div ref={anchorRef} className="ca-pill-root ca-pill-anchor" data-pill-state={state}>
			<button
				ref={buttonRef}
				type="button"
				className={`ca-status-pill is-${state}`}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-controls={open ? popoverId : undefined}
				aria-label={ariaLabel}
				aria-busy={loading && view === null ? true : undefined}
				title={tooltip}
				onClick={onToggle}
			>
				<span className={`ca-pill-minibar${segments.length === 0 ? ' is-empty' : ''}`} aria-hidden="true">
					{segments.map((segment) => (
						<span
							key={segment.kind}
							className={`ca-pill-seg is-${segment.kind}`}
							style={{ width: `${segment.percent}%` }}
						/>
					))}
				</span>

				{view === null ? (
					<span className="ca-pill-values ca-tabular">
						{state === 'error' ? (
							<span className="ca-pill-number">—</span>
						) : (
							<>
								<span className="ca-pill-number">— / —</span>
								<span className="ca-pill-sep" aria-hidden="true">
									·
								</span>
								<span className="ca-pill-rate">—</span>
							</>
						)}
					</span>
				) : !view.available ? (
					<span className="ca-pill-values">
						<span className="ca-pill-number">—</span>
						<span className="ca-pill-sep" aria-hidden="true">
							·
						</span>
						<span className="ca-pill-rate">{t('pill.unavailable')}</span>
					</span>
				) : (
					<>
						<span className="ca-pill-values ca-tabular">
							<span className="ca-pill-number">{formatUsageShort(view.total, view.cap)}</span>
							<span className="ca-pill-sep" aria-hidden="true">
								·
							</span>
							<span className="ca-pill-rate">{formatHitRate(view.cache)}</span>
						</span>
						{view.frozen ? (
							<span className="ca-pill-badge ca-pill-frozen">
								<PauseIcon />
								{t('pill.frozen')}
							</span>
						) : null}
						{view.overBudget ? (
							<span className="ca-pill-badge ca-pill-warn">
								<WarnIcon size={11} />
								{t('pill.overBudget')}
							</span>
						) : null}
					</>
				)}
			</button>

			{hasError ? (
				<button
					type="button"
					className="ca-pill-retry"
					aria-label={t('pill.retry')}
					title={t('pill.retry')}
					aria-busy={loading ? true : undefined}
					disabled={loading}
					onClick={onRetry}
				>
					<RetryIcon />
				</button>
			) : null}
		</div>
	)
}
