/**
 * Portal popover for the runtime status pill: usage breakdown, legend, cache
 * and compaction statistics, read-only Core Memory preview, and session-level
 * freeze / temporary-preset controls.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { WarnIcon } from '../components/controls.js'
import type { SessionControlResult } from '../host-api.js'
import type { HostServices } from '../components/types.js'
import { formatInt } from '../format.js'
import { formatError } from '../i18n.js'
import type { Translate } from '../i18n.js'
import { CloseIcon, ExternalLinkIcon, PauseIcon, RetryIcon } from './icons.js'
import {
	computePopoverPosition,
	coreMemoryPreview,
	formatCompactTokens,
	formatHitRate,
	formatUsageFull,
	isTempPresetValue,
	presetLabelKey,
	tempPresetSelectValue,
} from './pill-model.js'
import type { NormalizedSessionStatus, PopoverPosition } from './pill-model.js'
import type { SessionStatusError } from './useSessionStatus.js'

export interface StatusPopoverProps {
	anchorRef: RefObject<HTMLDivElement | null>
	popoverId: string
	titleId: string
	sessionId: string
	view: NormalizedSessionStatus | null
	loading: boolean
	error: SessionStatusError | null
	host: HostServices
	version: string | null
	t: Translate
	onClose: (returnFocus: boolean) => void
	onRetry: () => void
	applyControlResult: (result: SessionControlResult) => void
	patchView: (patch: Partial<NormalizedSessionStatus>, expectedSessionId?: string) => void
	refresh: () => Promise<void>
}

function toControlError(error: unknown): { code: string; message: string } {
	if (error !== null && typeof error === 'object' && 'code' in error) {
		const code = typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : 'unavailable'
		const message =
			error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? '')
		return { code, message }
	}
	if (error instanceof Error) return { code: 'unavailable', message: error.message }
	return { code: 'unavailable', message: String(error) }
}

function errorMessage(error: SessionStatusError, t: Translate): string {
	return formatError('route', error.code, error.message, t)
}

function presetLabel(preset: string | null | undefined, t: Translate): string {
	if (preset === null || preset === undefined || preset.trim() === '') return t('popover.controls.presetUnknown')
	const key = presetLabelKey(preset)
	return key !== null ? t(key) : preset
}

function focusableElements(root: HTMLElement): HTMLElement[] {
	const selector = [
		'button:not([disabled])',
		'select:not([disabled])',
		'input:not([disabled])',
		'a[href]',
		'[tabindex]:not([tabindex="-1"])',
	].join(',')
	return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
		(element) => element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length > 0,
	)
}

export function StatusPopover({
	anchorRef,
	popoverId,
	titleId,
	sessionId,
	view,
	loading,
	error,
	host,
	version,
	t,
	onClose,
	onRetry,
	applyControlResult,
	patchView,
	refresh,
}: StatusPopoverProps): ReactNode {
	const popoverRef = useRef<HTMLDivElement | null>(null)
	const [position, setPosition] = useState<PopoverPosition | null>(null)
	const [freezeBusy, setFreezeBusy] = useState(false)
	const [presetBusy, setPresetBusy] = useState(false)
	const [controlError, setControlError] = useState<string | null>(null)
	const [openSettingsError, setOpenSettingsError] = useState<string | null>(null)
	const latestSessionRef = useRef(sessionId)
	latestSessionRef.current = sessionId

	const anyBusy = freezeBusy || presetBusy

	// A different session owns different control outcomes; drop stale inline errors.
	useEffect(() => {
		setControlError(null)
		setOpenSettingsError(null)
	}, [sessionId])

	const updatePosition = useCallback((): void => {
		const anchor = anchorRef.current
		const popover = popoverRef.current
		if (anchor === null || popover === null) return
		if (!anchor.isConnected) {
			onClose(false)
			return
		}
		const anchorRect = anchor.getBoundingClientRect()
		const popoverRect = popover.getBoundingClientRect()
		const next = computePopoverPosition(
			{
				left: anchorRect.left,
				top: anchorRect.top,
				right: anchorRect.right,
				bottom: anchorRect.bottom,
				width: anchorRect.width,
				height: anchorRect.height,
			},
			{ width: popoverRect.width, height: popoverRect.height },
			{ width: window.innerWidth, height: window.innerHeight },
		)
		setPosition((previous) => {
			if (
				previous !== null &&
				previous.top === next.top &&
				previous.left === next.left &&
				previous.placement === next.placement &&
				previous.maxHeight === next.maxHeight
			) {
				return previous
			}
			return next
		})
	}, [anchorRef, onClose])

	// Initial measure + reposition on content changes (before paint).
	useLayoutEffect(() => {
		updatePosition()
	}, [updatePosition, view, loading, error, freezeBusy, presetBusy, controlError, openSettingsError])

	// Reposition on resize, any scroll container, and size changes.
	useEffect(() => {
		let frame: number | null = null
		const schedule = (): void => {
			if (frame !== null) return
			const request =
				typeof window.requestAnimationFrame === 'function'
					? window.requestAnimationFrame.bind(window)
					: (callback: () => void) => window.setTimeout(callback, 16)
			frame = request(() => {
				frame = null
				updatePosition()
			})
		}
		const cancel =
			typeof window.cancelAnimationFrame === 'function'
				? window.cancelAnimationFrame.bind(window)
				: window.clearTimeout.bind(window)
		window.addEventListener('resize', schedule)
		window.addEventListener('scroll', schedule, true)
		let observer: ResizeObserver | undefined
		if (typeof ResizeObserver === 'function') {
			observer = new ResizeObserver(schedule)
			if (popoverRef.current !== null) observer.observe(popoverRef.current)
			if (anchorRef.current !== null) observer.observe(anchorRef.current)
		}
		return () => {
			if (frame !== null) cancel(frame)
			window.removeEventListener('resize', schedule)
			window.removeEventListener('scroll', schedule, true)
			observer?.disconnect()
		}
	}, [anchorRef, updatePosition])

	// Focus the close button once the popover is positioned and visible.
	const focusedRef = useRef(false)
	useEffect(() => {
		if (position === null || focusedRef.current) return
		focusedRef.current = true
		const first =
			popoverRef.current?.querySelector<HTMLElement>('[data-popover-autofocus]') ??
			popoverRef.current
		first?.focus()
	}, [position])

	// Esc close, focus trap, and outside pointer close.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === 'Escape') {
				event.preventDefault()
				event.stopPropagation()
				onClose(true)
				return
			}
			if (event.key !== 'Tab') return
			const root = popoverRef.current
			if (root === null) return
			const focusable = focusableElements(root)
			if (focusable.length === 0) {
				event.preventDefault()
				root.focus()
				return
			}
			const first = focusable[0]
			const last = focusable[focusable.length - 1]
			const active = document.activeElement
			if (!(active instanceof HTMLElement) || !root.contains(active)) {
				event.preventDefault()
				;(event.shiftKey ? last : first)?.focus()
				return
			}
			if (event.shiftKey && active === first) {
				event.preventDefault()
				last?.focus()
			} else if (!event.shiftKey && active === last) {
				event.preventDefault()
				first?.focus()
			}
		}
		const onPointerDown = (event: PointerEvent): void => {
			const target = event.target
			if (!(target instanceof Node)) return
			if (popoverRef.current?.contains(target)) return
			if (anchorRef.current?.contains(target)) return
			onClose(false)
		}
		document.addEventListener('keydown', onKeyDown, true)
		document.addEventListener('pointerdown', onPointerDown, true)
		return () => {
			document.removeEventListener('keydown', onKeyDown, true)
			document.removeEventListener('pointerdown', onPointerDown, true)
		}
	}, [anchorRef, onClose])

	const handleFreeze = useCallback(async (): Promise<void> => {
		if (view === null || !view.available || anyBusy) return
		const actionSessionId = sessionId
		const previousFrozen = view.frozen
		const nextFrozen = !view.frozen
		setControlError(null)
		setFreezeBusy(true)
		// Optimistic toggle; a failure rolls back only the frozen bit so concurrent
		// poll data for other fields is preserved.
		patchView({ frozen: nextFrozen }, actionSessionId)
		try {
			const result = await host.api.sessionControl({
				sessionId: actionSessionId,
				action: nextFrozen ? 'freeze' : 'unfreeze',
			})
			if (latestSessionRef.current !== actionSessionId) return
			applyControlResult(result)
			void refresh()
		} catch (caught) {
			if (latestSessionRef.current !== actionSessionId) return
			patchView({ frozen: previousFrozen }, actionSessionId)
			const info = toControlError(caught)
			setControlError(formatError('route', info.code, info.message, t))
		} finally {
			setFreezeBusy(false)
		}
	}, [anyBusy, applyControlResult, host, patchView, refresh, sessionId, t, view])

	const handlePresetChange = useCallback(
		async (rawValue: string): Promise<void> => {
			if (view === null || !view.available || anyBusy) return
			setControlError(null)
			if (rawValue !== '' && !isTempPresetValue(rawValue)) {
				setControlError(t('pill.error.invalidPreset'))
				return
			}
			const actionSessionId = sessionId
			const previousOverride = view.overridePreset
			const nextOverride = rawValue === '' ? null : rawValue
			setPresetBusy(true)
			patchView({ overridePreset: nextOverride }, actionSessionId)
			try {
				const result: SessionControlResult =
					rawValue === ''
						? await host.api.sessionControl({ sessionId: actionSessionId, action: 'clear-preset' })
						: await host.api.sessionControl({
								sessionId: actionSessionId,
								action: 'set-preset',
								preset: rawValue,
							})
				if (latestSessionRef.current !== actionSessionId) return
				applyControlResult(result)
				void refresh()
			} catch (caught) {
				if (latestSessionRef.current !== actionSessionId) return
				patchView({ overridePreset: previousOverride }, actionSessionId)
				const info = toControlError(caught)
				setControlError(formatError('route', info.code, info.message, t))
			} finally {
				setPresetBusy(false)
			}
		},
		[anyBusy, applyControlResult, host, patchView, refresh, sessionId, t, view],
	)

	const handleOpenSettings = useCallback((): void => {
		setOpenSettingsError(null)
		if (!host.openBundle()) setOpenSettingsError(t('popover.link.failed'))
	}, [host, t])

	const presetValue = tempPresetSelectValue(view)
	const followGlobalPreset =
		view !== null && view.available && view.overridePreset === null ? view.effectivePreset : null
	const followGlobalLabel =
		followGlobalPreset !== null
			? t('popover.controls.presetFollow', { preset: presetLabel(followGlobalPreset, t) })
			: t('popover.controls.presetFollowGeneric')
	const canOpenSettings = typeof host.canOpenBundle === 'function' ? host.canOpenBundle() : true
	const preview = coreMemoryPreview(view?.coreMemory)
	const errorText = error !== null ? errorMessage(error, t) : null
	const clampedText =
		view !== null && view.clampedFrom !== null
			? view.modelContextWindow !== null && view.modelContextWindow > 0
				? t('popover.clamped.hint', {
						from: presetLabel(view.clampedFrom, t),
						to: presetLabel(view.effectivePreset, t),
						window: formatCompactTokens(view.modelContextWindow),
					})
				: t('popover.clamped.hintNoWindow', {
						from: presetLabel(view.clampedFrom, t),
						to: presetLabel(view.effectivePreset, t),
					})
			: null

	const style: CSSProperties =
		position === null
			? { top: 0, left: 0, visibility: 'hidden' }
			: {
					top: position.top,
					left: position.left,
					maxHeight: position.maxHeight,
					visibility: 'visible',
				}

	const content = (
		<div
			ref={popoverRef}
			id={popoverId}
			className="ca-pill-root ca-status-popover"
			role="dialog"
			aria-modal="false"
			aria-labelledby={titleId}
			data-placement={position?.placement ?? 'top'}
			tabIndex={-1}
			style={style}
		>
			<div className="ca-pop-head">
				<div className="ca-pop-heading">
					<div className="ca-pop-eyebrow">{t('popover.eyebrow')}</div>
					<div className="ca-pop-title-row">
						<h2 className="ca-pop-title" id={titleId}>
							{t('popover.title')}
						</h2>
						{loading ? (
							<span className="ca-pop-refreshing" role="status" aria-label={t('popover.refreshing')}>
								<span className="ca-pop-spinner" aria-hidden="true" />
							</span>
						) : null}
					</div>
				</div>
				<button
					type="button"
					className="ca-pop-icon-btn"
					aria-label={t('popover.close')}
					title={t('popover.close')}
					data-popover-autofocus=""
					onClick={() => onClose(true)}
				>
					<CloseIcon />
				</button>
			</div>

			<div className="ca-pop-body">
				{errorText !== null ? (
					<div className="ca-pop-error" role="alert">
						<div className="ca-pop-error-text">
							<span>{errorText}</span>
							{view !== null ? <span className="ca-pop-error-note">{t('popover.error.stale')}</span> : null}
						</div>
						<button
							type="button"
							className="ca-pop-retry-btn"
							disabled={loading}
							onClick={onRetry}
						>
							<RetryIcon size={12} />
							{t('popover.error.retry')}
						</button>
					</div>
				) : null}

				{view === null && loading && errorText === null ? (
					<div className="ca-pop-loading" role="status">
						<span className="ca-pop-spinner" aria-hidden="true" />
						<span>{t('popover.loading')}</span>
					</div>
				) : null}

				{view !== null && !view.available ? (
					<div className="ca-pop-empty" role="status">
						<strong>{t('popover.unavailable.title')}</strong>
						<p>{t('popover.unavailable.desc')}</p>
					</div>
				) : null}

				{view !== null && view.available ? (
					<>
						<div className="ca-pop-usage-head">
							<span className="ca-pop-usage-label">{t('popover.usage.label')}</span>
							<span className={`ca-pop-usage-value ca-tabular${view.overBudget ? ' is-over-budget' : ''}`}>
								{formatUsageFull(view.total, view.cap)}{' '}
								<span className="ca-pop-usage-unit">{t('popover.usage.unit')}</span>
							</span>
						</div>
						<div className="ca-pop-bar" aria-hidden="true">
							{view.segments.map((segment) => (
								<span
									key={segment.kind}
									className={`ca-pop-seg is-${segment.kind}`}
									style={{ width: `${segment.percent}%` }}
								/>
							))}
						</div>
						{view.overBudget ? (
							<div className="ca-pop-overbudget">
								<WarnIcon size={12} />
								<span>{t('popover.overBudget')}</span>
							</div>
						) : null}
						{clampedText !== null ? (
							<div className="ca-pop-clamped" role="status">
								<span>{clampedText}</span>
							</div>
						) : null}
						{view.segments.length > 0 ? (
							<ul className="ca-pop-legend" aria-label={t('popover.legend.aria')}>
								{view.segments.map((segment) => (
									<li key={segment.kind} className="ca-pop-legend-item">
										<span className={`ca-legend-dot is-${segment.kind}`} aria-hidden="true" />
										<span>{t(`pill.seg.${segment.kind}`)}</span>
										<span className="ca-tabular">{formatCompactTokens(segment.tokens)}</span>
									</li>
								))}
							</ul>
						) : (
							<div className="ca-pop-legend-empty">{t('popover.legend.empty')}</div>
						)}

						<div className="ca-pop-metrics">
								<div className="ca-pop-metric">
									<span className="ca-pop-metric-label-row">
										<span className="ca-pop-metric-label">{t('popover.metric.cache')}</span>
										{view.cache !== null && view.cache.requests > 0 ? (
											<span className="ca-pop-metric-count ca-tabular">
												{t('popover.metric.cacheRequests', {
													count: formatInt(view.cache.requests),
												})}
											</span>
										) : null}
									</span>
									<span className="ca-pop-metric-value ca-tabular">{formatHitRate(view.cache)}</span>
									<span className="ca-pop-metric-sub ca-tabular">
										{view.cache !== null && view.cache.requests > 0
											? t('popover.metric.cacheSub', {
													read: formatInt(view.cache.cacheReadTokens),
													input: formatInt(view.cache.inputTokens),
												})
											: t('popover.metric.cacheEmpty')}
									</span>
								</div>
							<div className="ca-pop-metric">
								<span className="ca-pop-metric-label">{t('popover.metric.compactions')}</span>
								{(() => {
									const transitions = view.transitions
									const items: string[] = []
									if (transitions.demotions > 0) {
										items.push(t('popover.transition.demotions', { count: formatInt(transitions.demotions) }))
									}
									if (transitions.merges > 0) {
										items.push(t('popover.transition.merges', { count: formatInt(transitions.merges) }))
									}
									if (transitions.localFolds > 0) {
										items.push(
											t('popover.transition.localFolds', { count: formatInt(transitions.localFolds) }),
										)
									}
									if (transitions.llmFolds > 0) {
										items.push(t('popover.transition.llmFolds', { count: formatInt(transitions.llmFolds) }))
									}
									if (transitions.offloads > 0) {
										items.push(t('popover.transition.offloads', { count: formatInt(transitions.offloads) }))
									}
									if (view.declined.total > 0) {
										items.push(t('popover.transition.declined', { count: formatInt(view.declined.total) }))
									}
									const subItems: string[] = []
									if (items.length > 2) subItems.push(...items.slice(2))
									if (view.declined.top !== null) {
										subItems.push(
											t('popover.transition.declinedTop', {
												reason: view.declined.top.reason,
												count: formatInt(view.declined.top.count),
											}),
										)
									}
									if (view.saturated) subItems.push(t('popover.transition.saturated'))
									const mainText =
										items.length > 0 ? items.slice(0, 2).join(' · ') : t('popover.metric.compactionsEmpty')
									return (
										<>
											<span className="ca-pop-metric-value">{mainText}</span>
											{subItems.length > 0 ? (
												<span className="ca-pop-metric-sub">{subItems.join(' · ')}</span>
											) : null}
										</>
									)
								})()}
							</div>
						</div>

						<section className="ca-pop-core" aria-labelledby={`${titleId}-core`}>
							<div className="ca-pop-core-head">
								<span id={`${titleId}-core`}>{t('popover.core.title')}</span>
								{!preview.empty ? (
									<span className="ca-pop-core-count">
										{t('popover.core.lines', { count: formatInt(preview.lineCount) })}
									</span>
								) : null}
							</div>
							{preview.empty ? (
								<p className="ca-pop-core-empty">{t('popover.core.empty')}</p>
							) : (
								<pre className="ca-pop-core-body" tabIndex={0}>
									{preview.text}
								</pre>
							)}
						</section>
					</>
				) : null}
			</div>

			<div className="ca-pop-footer-wrap">
				{view !== null && view.available ? (
					<>
						<div className="ca-pop-controls">
							<button
								type="button"
								className={`ca-btn ca-btn-secondary ca-btn-sm ca-pop-freeze${view.frozen ? ' is-frozen' : ''}${freezeBusy ? ' is-busy' : ''}`}
								disabled={anyBusy}
								aria-busy={freezeBusy}
								onClick={() => {
									void handleFreeze()
								}}
							>
								{freezeBusy ? <span className="ca-pop-spinner" aria-hidden="true" /> : null}
								{view.frozen ? t('popover.controls.unfreeze') : t('popover.controls.freeze')}
								{freezeBusy ? (
									<span className="ca-sr-only">{t('popover.controls.busy')}</span>
								) : null}
							</button>
							<label className="ca-pop-preset">
								<span className="ca-field-label">{t('popover.controls.presetLabel')}</span>
								<span className="ca-pop-select-wrap">
									<select
										className="ca-pop-select"
										value={presetValue}
										disabled={anyBusy}
										aria-busy={presetBusy}
										aria-label={t('popover.controls.presetLabel')}
										onChange={(event) => {
											void handlePresetChange(event.target.value)
										}}
									>
										<option value="">{followGlobalLabel}</option>
										<option value="tight">{t('popover.preset.tight')}</option>
										<option value="fusion">{t('popover.preset.fusion')}</option>
										<option value="long">{t('popover.preset.long')}</option>
										<option value="ultra">{t('popover.preset.ultra')}</option>
									</select>
									{presetBusy ? (
										<span className="ca-pop-spinner ca-pop-select-spinner" aria-hidden="true" />
									) : null}
								</span>
							</label>
						</div>
						{controlError !== null ? (
							<div className="ca-pop-control-error" role="alert">
								{controlError}
							</div>
						) : null}
						<div className="ca-pop-note">{t('popover.controls.note')}</div>
						{view.frozen ? (
							<div className="ca-pop-frozen-banner" role="status">
								<PauseIcon size={12} />
								<span>{t('popover.frozen.banner')}</span>
							</div>
						) : null}
					</>
				) : null}

				<div className="ca-pop-footer">
					{canOpenSettings ? (
						<button type="button" className="ca-pop-link" onClick={handleOpenSettings}>
							{t('popover.link.settings')}
							<ExternalLinkIcon />
						</button>
					) : null}
					{version !== null && version.trim() !== '' ? (
						<span className="ca-pop-version">{`v${version.trim()}`}</span>
					) : null}
				</div>
				{openSettingsError !== null ? (
					<div className="ca-pop-control-error" role="alert">
						{openSettingsError}
					</div>
				) : null}
			</div>
		</div>
	)

	if (typeof document === 'undefined') return null
	return createPortal(content, document.body)
}
