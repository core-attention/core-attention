/**
 * Audit & debug tab: audit ledger/storage rotation and the opt-in Debug log
 * panel (level/events/content/path/rotation, storage stats, tail preview,
 * clear confirmation, copy path).
 */
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { NumberField, Section, Segmented, ShieldIcon, SwitchRow, TextField } from './controls.js'
import {
	DEBUG_EVENT_CATEGORIES,
	fieldDomId,
	toggleDebugEvent,
} from '../settings-model.js'
import type { FieldErrors, SettingsDraft, SettingsMode } from '../settings-model.js'
import { formatBytes } from '../format.js'
import type { Translate } from '../i18n.js'
import type { StatsState, StatusView, TailState } from './types.js'

export interface AuditTabProps {
	t: Translate
	draft: SettingsDraft
	mode: SettingsMode
	disabled: boolean
	errors: FieldErrors
	status: StatusView
	stats: StatsState
	tailOpen: boolean
	tail: TailState
	clearConfirm: boolean
	clearing: boolean
	clearError: string | null
	clearDone: boolean
	copyState: 'idle' | 'copied' | 'failed'
	resolvedDebugPath: string
	onDraftChange: (
		updater: (draft: SettingsDraft) => SettingsDraft,
		options?: { windowReset?: boolean },
	) => void
	onRetryStats: () => void
	onToggleTail: () => void
	onRetryTail: () => void
	onRequestClear: () => void
	onCancelClear: () => void
	onConfirmClear: () => void
	onCopyPath: () => void
}

function errorText(t: Translate, errors: FieldErrors, path: string): string | undefined {
	const key = errors[path]
	return key === undefined ? undefined : t(key)
}

export function AuditTab({
	t,
	draft,
	mode,
	disabled,
	errors,
	status,
	stats,
	tailOpen,
	tail,
	clearConfirm,
	clearing,
	clearError,
	clearDone,
	copyState,
	resolvedDebugPath,
	onDraftChange,
	onRetryStats,
	onToggleTail,
	onRetryTail,
	onRequestClear,
	onCancelClear,
	onConfirmClear,
	onCopyPath,
}: AuditTabProps): ReactNode {
	const cancelClearRef = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (clearConfirm) cancelClearRef.current?.focus()
	}, [clearConfirm])

	const fallbackResolvedPath =
		status.status === 'ready' && typeof status.data.resolvedPaths?.debug === 'string'
			? status.data.resolvedPaths.debug
			: ''
	const debugPathLabel = resolvedDebugPath !== '' ? resolvedDebugPath : fallbackResolvedPath

	let statsText: string
	let statsDotClass = 'ca-debug-status-dot'
	if (stats.status === 'ready') {
		const info = stats.data.debug
		const lines = typeof info.lines === 'number' ? info.lines : undefined
		if (info.exists) {
			statsText =
				lines !== undefined
					? t('debug.status.exists', { size: formatBytes(info.bytes), lines })
					: t('debug.status.existsNoLines', { size: formatBytes(info.bytes) })
		} else {
			statsDotClass = 'ca-debug-status-dot is-muted'
			statsText = t('debug.status.missing')
		}
	} else if (stats.status === 'error') {
		statsDotClass = 'ca-debug-status-dot is-muted'
		statsText = stats.message
	} else {
		statsDotClass = 'ca-debug-status-dot is-muted'
		statsText = t('debug.status.loading')
	}

	const copyLabel =
		copyState === 'copied'
			? t('debug.action.copied')
			: copyState === 'failed'
				? t('debug.action.copyFailed')
				: t('debug.action.copyPath')

	return (
		<>
			<Section id="ca-sec-ledger" title={t('audit.ledger.title')} subtitle={t('audit.ledger.subtitle')}>
				<div className="ca-rows">
					<SwitchRow
						id="ca-ledger-enabled"
						label={t('audit.ledger.enabled.label')}
						description={t('audit.ledger.enabled.desc')}
						checked={draft.ledger.enabled}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, ledger: { ...current.ledger, enabled: next } }))
						}}
					/>
				</div>

				{mode === 'advanced' ? (
					<div className="ca-field-grid">
						<TextField
							id={fieldDomId('ledger.path')}
							className="ca-field span-2"
							label={t('audit.ledger.path')}
							value={draft.ledger.path}
							placeholder={t('audit.ledger.path.placeholder')}
							hint={t('audit.ledger.path.hint')}
							mono
							disabled={disabled}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, ledger: { ...current.ledger, path: value } }))
							}}
						/>
						<NumberField
							id={fieldDomId('ledger.maxBytes')}
							label={t('audit.ledger.maxBytes')}
							value={draft.ledger.maxBytes}
							min={0}
							step={1048576}
							hint={t('audit.ledger.maxBytes.hint')}
							disabled={disabled}
							error={errorText(t, errors, 'ledger.maxBytes')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, ledger: { ...current.ledger, maxBytes: value ?? 0 } }))
							}}
						/>
						<NumberField
							id={fieldDomId('storage.maxBytes')}
							label={t('audit.storage.maxBytes')}
							value={draft.storage.maxBytes}
							min={0}
							step={1048576}
							disabled={disabled}
							error={errorText(t, errors, 'storage.maxBytes')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, storage: { ...current.storage, maxBytes: value ?? 0 } }))
							}}
						/>
						<NumberField
							id={fieldDomId('ledger.rotateKeep')}
							label={t('audit.ledger.rotateKeep')}
							value={draft.ledger.rotateKeep}
							min={0}
							step={1}
							hint={t('audit.ledger.rotateKeep.hint')}
							disabled={disabled}
							error={errorText(t, errors, 'ledger.rotateKeep')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, ledger: { ...current.ledger, rotateKeep: value ?? 0 } }))
							}}
						/>
						<NumberField
							id={fieldDomId('storage.rotateKeep')}
							label={t('audit.storage.rotateKeep')}
							value={draft.storage.rotateKeep}
							min={0}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'storage.rotateKeep')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, storage: { ...current.storage, rotateKeep: value ?? 0 } }))
							}}
						/>
					</div>
				) : null}
			</Section>

			<Section id="ca-sec-debug" title={t('debug.title')} subtitle={t('debug.subtitle')}>
				<div className="ca-rows">
					<SwitchRow
						id="ca-debug-enabled"
						label={t('debug.toggle.label')}
						description={t('debug.toggle.desc')}
						checked={draft.debug.enabled}
						disabled={disabled}
							ariaControls={draft.debug.enabled ? 'ca-debug-panel' : undefined}
							ariaExpanded={draft.debug.enabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, debug: { ...current.debug, enabled: next } }))
						}}
					/>
				</div>

				{!draft.debug.enabled ? (
					<p className="ca-hint ca-mt-8">{t('debug.offSummary')}</p>
				) : (
					<div className="ca-debug-panel" id="ca-debug-panel">
						<div className="ca-debug-panel-head">
							<span className="ca-debug-panel-title">{t('debug.panel.title')}</span>
							<span className="ca-debug-panel-note">{t('debug.panel.note')}</span>
						</div>

						<div className="ca-field">
							<span className="ca-field-label" id="ca-debug-level-label">
								{t('debug.level.label')}
							</span>
							<Segmented
								labelledBy="ca-debug-level-label"
								value={draft.debug.level}
								options={[
									{ value: 'summary', label: t('debug.level.summary') },
									{ value: 'verbose', label: t('debug.level.verbose') },
								]}
								disabled={disabled}
								onChange={(value) => {
									onDraftChange((current) => ({
										...current,
										debug: { ...current.debug, level: value === 'verbose' ? 'verbose' : 'summary' },
									}))
								}}
							/>
							<span className="ca-field-hint">{t('debug.level.hint')}</span>
						</div>

						{mode === 'advanced' ? (
							<>
								<div className="ca-field">
									<span className="ca-field-label" id="ca-debug-events-label">
										{t('debug.events.label')}
									</span>
									<div className="ca-chips" role="group" aria-labelledby="ca-debug-events-label">
										{DEBUG_EVENT_CATEGORIES.map((eventName) => {
											const pressed = draft.debug.events.includes(eventName)
											return (
												<button
													key={eventName}
													type="button"
													className="ca-chip"
													aria-pressed={pressed}
													disabled={disabled}
													onClick={() => {
														onDraftChange((current) => ({
															...current,
															debug: {
																...current.debug,
																events: toggleDebugEvent(current.debug.events, eventName),
															},
														}))
													}}
												>
													{t(`debug.events.${eventName}`)}
												</button>
											)
										})}
									</div>
								</div>

								<div>
									<SwitchRow
										id="ca-debug-includeContent"
										label={t('debug.includeContent.label')}
										description={t('debug.includeContent.desc')}
										checked={draft.debug.includeContent}
										disabled={disabled}
										onChange={(next) => {
											onDraftChange((current) => ({
												...current,
												debug: { ...current.debug, includeContent: next },
											}))
										}}
									/>
									<div className="ca-privacy-hint ca-mt-8" role="note">
										<ShieldIcon />
										<span>{t('debug.privacy', { chars: draft.debug.maxPreviewChars })}</span>
									</div>
								</div>

								<TextField
									id={fieldDomId('debug.path')}
									label={t('debug.path.label')}
									value={draft.debug.path}
									placeholder={t('debug.path.placeholder')}
									hint={
										<>
											{t('debug.path.resolved')}
											<code className="ca-path-code">{debugPathLabel || '—'}</code>
										</>
									}
									mono
									disabled={disabled}
									onChange={(value) => {
										onDraftChange((current) => ({ ...current, debug: { ...current.debug, path: value } }))
									}}
								/>

								<div className="ca-field-grid cols-3">
									<NumberField
										id={fieldDomId('debug.maxPreviewChars')}
										label={t('debug.maxPreviewChars')}
										value={draft.debug.maxPreviewChars}
										min={0}
										max={2000}
										step={50}
										disabled={disabled}
										error={errorText(t, errors, 'debug.maxPreviewChars')}
										onChange={(value) => {
											onDraftChange((current) => ({
												...current,
												debug: { ...current.debug, maxPreviewChars: value ?? 0 },
											}))
										}}
									/>
									<NumberField
										id={fieldDomId('debug.maxBytes')}
										label={t('debug.maxBytes')}
										value={draft.debug.maxBytes}
										min={0}
										step={1048576}
										disabled={disabled}
										error={errorText(t, errors, 'debug.maxBytes')}
										onChange={(value) => {
											onDraftChange((current) => ({
												...current,
												debug: { ...current.debug, maxBytes: value ?? 0 },
											}))
										}}
									/>
									<NumberField
										id={fieldDomId('debug.rotateKeep')}
										label={t('debug.rotateKeep')}
										value={draft.debug.rotateKeep}
										min={0}
										step={1}
										disabled={disabled}
										error={errorText(t, errors, 'debug.rotateKeep')}
										onChange={(value) => {
											onDraftChange((current) => ({
												...current,
												debug: { ...current.debug, rotateKeep: value ?? 0 },
											}))
										}}
									/>
								</div>
							</>
						) : (
							<p className="ca-hint">{t('debug.simpleHint')}</p>
						)}

						<div className="ca-debug-status">
							<div className="ca-debug-status-main">
								<div className="ca-debug-status-line">
									<span className={statsDotClass} aria-hidden="true" />
									<span className="ca-tabular" role="status" aria-live="polite">{statsText}</span>
									{stats.status === 'error' ? (
										<button type="button" className="ca-link-btn" onClick={onRetryStats}>
											{t('debug.status.retry')}
										</button>
									) : null}
								</div>
								{debugPathLabel !== '' ? <span className="ca-path-code">{debugPathLabel}</span> : null}
							</div>
							<div className="ca-debug-actions">
								<button
									type="button"
									className="ca-btn ca-btn-ghost ca-btn-sm"
									disabled={debugPathLabel === ''}
									aria-live="polite"
									onClick={onCopyPath}
								>
									{copyLabel}
								</button>
								<button
									type="button"
									className="ca-btn ca-btn-ghost ca-btn-sm"
									aria-expanded={tailOpen}
									aria-controls={tailOpen ? 'ca-debug-tail' : undefined}
									onClick={onToggleTail}
								>
									{tailOpen ? t('debug.action.tailClose') : t('debug.action.tail')}
								</button>
								<button
									type="button"
									className="ca-btn ca-btn-ghost ca-btn-sm ca-btn-danger"
									disabled={disabled || clearing}
									onClick={onRequestClear}
								>
									{t('debug.action.clear')}
								</button>
							</div>
						</div>

						{clearConfirm ? (
							<div
								className="ca-clear-confirm"
								role="group"
								aria-label={t('debug.action.clear')}
								onKeyDown={(event) => {
									if (event.key === 'Escape') {
										event.stopPropagation()
										onCancelClear()
									}
								}}
							>
								<span>{t('debug.clear.confirm')}</span>
								<button
									ref={cancelClearRef}
									type="button"
									className="ca-btn ca-btn-secondary ca-btn-sm"
									disabled={clearing}
									onClick={onCancelClear}
								>
									{t('debug.action.clearCancel')}
								</button>
								<button
									type="button"
									className="ca-btn ca-btn-danger ca-btn-sm"
									disabled={clearing || disabled}
									aria-busy={clearing}
									onClick={onConfirmClear}
								>
									{clearing ? t('debug.action.clearing') : t('debug.action.clearConfirm')}
								</button>
								{clearError ? (
									<span className="ca-field-error" role="alert">
										{t('debug.clear.error', { reason: clearError })}
									</span>
								) : null}
							</div>
						) : null}

						{clearDone ? (
							<div className="ca-inline-result is-success" role="status">
								{t('debug.clear.done')}
							</div>
						) : null}

						{tailOpen ? (
							<div id="ca-debug-tail" className="ca-mt-8">
								{tail.status === 'loading' ? (
									<div className="ca-inline-result" role="status">
										{t('debug.tail.loading')}
									</div>
								) : tail.status === 'error' ? (
									<div className="ca-inline-result is-error" role="status">
										<span>{t('debug.tail.error', { reason: tail.message })}</span>
										<button type="button" className="ca-link-btn" onClick={onRetryTail}>
											{t('debug.tail.retry')}
										</button>
									</div>
								) : tail.status === 'ready' ? (
									tail.lines.length === 0 ? (
										<div className="ca-inline-result" role="status">
											{t('debug.tail.empty')}
										</div>
									) : (
										<pre className="ca-log-tail" aria-label={t('debug.tail.aria')}>
											{tail.lines.join('\n')}
										</pre>
									)
								) : null}
							</div>
						) : null}
					</div>
				)}
			</Section>
		</>
	)
}
