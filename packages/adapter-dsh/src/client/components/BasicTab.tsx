/**
 * Basics tab: window budget presets + stacked preview, runtime modes, advanced
 * offload/guards/convergence tuning, and the update channel section.
 */
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import {
	ChevronRightIcon,
	CheckIcon,
	NumberField,
	Section,
	Segmented,
	SwitchRow,
	TagList,
	TextField,
} from './controls.js'
import {
	PRESET_ORDER,
	PRESET_PROFILES,
	WINDOW_KEYS,
	applyPreset,
	fieldDomId,
	isPresetSelected,
	windowTotal,
} from '../settings-model.js'
import type { BudgetPresetName, FieldErrors, SettingsDraft, SettingsMode, WindowBudget } from '../settings-model.js'
import { formatInt, formatPresetBreakdown, formatTokens, formatVersion, formatWhen } from '../format.js'
import type { Translate } from '../i18n.js'
import type { StatusView, UpdateCheckState } from './types.js'

export interface BasicTabProps {
	t: Translate
	draft: SettingsDraft
	mode: SettingsMode
	disabled: boolean
	errors: FieldErrors
	customWindow: boolean
	onDraftChange: (
		updater: (draft: SettingsDraft) => SettingsDraft,
		options?: { windowReset?: boolean },
	) => void
	onRestorePreset: () => void
	status: StatusView
	updateCheck: UpdateCheckState
	onCheckUpdate: () => void
	onOpenBundle: () => boolean
}

const WINDOW_LAYER_META: readonly { key: keyof WindowBudget; cls: string; labelKey: string }[] = [
	{ key: 'coreMemory', cls: 'core', labelKey: 'window.layer.coreMemory' },
	{ key: 'heavy', cls: 'heavy', labelKey: 'window.layer.heavy' },
	{ key: 'mid', cls: 'mid', labelKey: 'window.layer.mid' },
	{ key: 'light', cls: 'light', labelKey: 'window.layer.light' },
	{ key: 'work', cls: 'work', labelKey: 'window.layer.work' },
]

function errorText(t: Translate, errors: FieldErrors, path: string): string | undefined {
	const key = errors[path]
	return key === undefined ? undefined : t(key)
}

export function BasicTab({
	t,
	draft,
	mode,
	disabled,
	errors,
	customWindow,
	onDraftChange,
	onRestorePreset,
	status,
	updateCheck,
	onCheckUpdate,
	onOpenBundle,
}: BasicTabProps): ReactNode {
	const cardRefs = useRef<Array<HTMLButtonElement | null>>([])
	const [openFailed, setOpenFailed] = useState(false)
	const total = windowTotal(draft.window)
	const selectedVisibleIndex = PRESET_ORDER.findIndex((name) => isPresetSelected(draft, name))
	const version = status.status === 'ready' ? status.data.version : null
	const now = Date.now()

	useEffect(() => {
		setOpenFailed(false)
	}, [updateCheck])

	const choosePreset = (name: BudgetPresetName): void => {
		onDraftChange((current) => applyPreset(current, name), { windowReset: true })
	}

	const onPresetKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
		if (disabled) return
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
			return
		}
		event.preventDefault()
		const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
		const nextIndex = (index + direction + PRESET_ORDER.length) % PRESET_ORDER.length
		const nextName = PRESET_ORDER[nextIndex]!
		const card = cardRefs.current[nextIndex]
		if (card) card.focus()
		choosePreset(nextName)
	}

	const setWindowValue = (key: keyof WindowBudget, value: number | null): void => {
		onDraftChange(
			(current) => ({
				...current,
				window: { ...current.window, [key]: value ?? 0 },
			}),
			{ windowReset: false },
		)
	}

	const scopeOptions = [
		{ value: 'all', label: t('run.scope.all') },
		{ value: 'subagent', label: t('run.scope.subagent') },
	]
	const channelOptions = [
		{ value: 'latest', label: t('update.channel.latest') },
		{ value: 'beta', label: t('update.channel.beta') },
	]

	const updateSummary = t('update.summary', {
		version: formatVersion(version),
		channel: draft.update.channel,
		state: draft.update.autoCheck ? t('update.summaryOn') : t('update.summaryOff'),
	})

	let updateResult: ReactNode
	if (updateCheck.status === 'idle') {
		updateResult = <span>{t('update.check.idle')}</span>
	} else if (updateCheck.status === 'checking') {
		updateResult = <span>{t('update.check.querying', { channel: draft.update.channel })}</span>
	} else if (updateCheck.status === 'error') {
		updateResult = (
			<>
				<span>{t('update.check.error', { reason: updateCheck.message })}</span>
				<span>{t('update.check.retryHint')}</span>
				<button type="button" className="ca-link-btn" onClick={onCheckUpdate}>
					{t('status.retry')}
				</button>
			</>
		)
	} else {
		const result = updateCheck.result
		const checkedAt = t('update.check.checkedAt', { time: formatWhen(result.checkedAt, now, t) })
		if (result.updateAvailable === true) {
			updateResult = (
				<>
					<span>
						{t('update.check.found', {
							version: formatVersion(result.latestVersion),
							current: formatVersion(result.currentVersion),
							channel: result.channel,
						})}
					</span>
					{result.releaseUrl ? (
						<a className="ca-link-btn" href={result.releaseUrl} target="_blank" rel="noreferrer">
							{t('update.check.release')}
						</a>
					) : null}
					<button
						type="button"
						className="ca-btn ca-btn-secondary ca-btn-sm"
						onClick={() => {
							const opened = onOpenBundle()
							setOpenFailed(!opened)
						}}
					>
						{t('update.check.view')}
					</button>
					<span className="ca-field-hint">{t('update.check.noAuto')}</span>
					<span className="ca-field-hint">{checkedAt}</span>
					{openFailed ? (
						<span className="ca-field-hint" role="status">
							{t('update.check.openFailed')}
						</span>
					) : null}
				</>
			)
		} else {
			updateResult = (
				<>
					<span>
						{t('update.check.latest', {
							version: formatVersion(result.latestVersion),
							channel: result.channel,
						})}
					</span>
					<span className="ca-field-hint">{checkedAt}</span>
				</>
			)
		}
	}

	return (
		<>
			<Section
				id="ca-sec-window"
				title={t('window.title')}
				subtitle={t('window.subtitle')}
				extra={
					customWindow ? (
						<>
							<span className="ca-tag ca-tag-warn">{t('window.customTag')}</span>
							<button
								type="button"
								className="ca-link-btn"
								disabled={disabled}
								onClick={onRestorePreset}
							>
								{t('window.restorePreset')}
							</button>
						</>
					) : undefined
				}
			>
				<div className="ca-preset-grid" role="radiogroup" aria-label={t('window.presetAria')}>
					{PRESET_ORDER.map((name, index) => {
						const profile = PRESET_PROFILES[name]
						const selected = isPresetSelected(draft, name)
						const tabIndex = selected ? 0 : selectedVisibleIndex === -1 && index === 0 ? 0 : -1
						return (
							<button
								key={name}
								ref={(element) => {
									cardRefs.current[index] = element
								}}
								type="button"
								className="ca-preset-card"
								role="radio"
								aria-checked={selected}
								tabIndex={tabIndex}
								disabled={disabled}
								onClick={() => {
									choosePreset(name)
								}}
								onKeyDown={(event) => {
									onPresetKeyDown(event, index)
								}}
							>
								<span className="ca-preset-top">
									<span>
										<span className="ca-preset-name">{t(`preset.${name}.name`)}</span>
										<span className="ca-preset-code"> {name}</span>
									</span>
									<span className="ca-preset-check" aria-hidden="true">
										<CheckIcon />
									</span>
								</span>
								<span className="ca-preset-cap">{formatTokens(profile.total)}</span>
								<span className="ca-preset-breakdown">{formatPresetBreakdown(profile.window)}</span>
								<span className="ca-preset-for">{t(`preset.${name}.for`)}</span>
							</button>
						)
					})}
				</div>

				<div className="ca-window-preview" aria-label={t('window.previewAria')}>
					<div className="ca-window-preview-head">
						<span className="ca-window-preview-title">{t('window.previewTitle')}</span>
						<span className="ca-window-preview-cap ca-tabular">
							{t('window.capLabel', { short: formatTokens(total), exact: formatInt(total) })}
						</span>
					</div>
					<div className="ca-window-bar" aria-hidden="true">
						{WINDOW_LAYER_META.map(({ key, cls, labelKey }) => {
							const value = draft.window[key]
							if (value <= 0 || total <= 0) return null
							return (
								<span
									key={key}
									className={`ca-window-seg ${cls}`}
									style={{ width: `${(value / total) * 100}%` }}
									title={`${t(labelKey)} ${formatInt(value)} tokens`}
								/>
							)
						})}
					</div>
					<div className="ca-window-legend">
						{WINDOW_LAYER_META.map(({ key, cls, labelKey }) => {
							const value = draft.window[key]
							if (value <= 0) return null
							return (
								<span className="ca-legend-item" key={key}>
									<span className={`ca-legend-dot ${cls}`} aria-hidden="true" />
									<span>
										{t(labelKey)} {formatTokens(value)}
									</span>
								</span>
							)
						})}
					</div>
				</div>
				{errors.window ? (
					<p className="ca-field-error ca-mt-8" role="alert">
						{t(errors.window)}
					</p>
				) : null}
				{mode === 'simple' ? <p className="ca-hint ca-mt-8">{t('window.simpleHint')}</p> : null}

				{mode === 'advanced' ? (
					<div className="ca-window-fields">
						{WINDOW_KEYS.map((key) => {
							const path = `window.${key}`
							const id = fieldDomId(path)
							return (
								<NumberField
									key={key}
									id={id}
									label={t(`window.field.${key}`)}
									value={draft.window[key]}
									min={0}
									step={1024}
									unit={t('window.unitTokens')}
									disabled={disabled}
									error={errorText(t, errors, path)}
									onChange={(value) => {
										setWindowValue(key, value)
									}}
								/>
							)
						})}
					</div>
				) : null}
			</Section>

			<Section id="ca-sec-mode" title={t('run.title')} subtitle={t('run.subtitle')}>
				<div className="ca-rows">
					<SwitchRow
						id="ca-run-auto"
						label={t('run.auto.label')}
						description={t('run.auto.desc')}
						checked={draft.auto}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, auto: next }))
						}}
					/>
					<SwitchRow
						id="ca-run-localFold"
						label={t('run.localFold.label')}
						description={t('run.localFold.desc')}
						checked={draft.localFold}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, localFold: next }))
						}}
					/>
					<SwitchRow
						id="ca-run-observeOnly"
						label={t('run.observeOnly.label')}
						description={t('run.observeOnly.desc')}
						checked={draft.observeOnly}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, observeOnly: next }))
						}}
					/>
					<SwitchRow
						id="ca-run-showStatusPill"
						label={t('run.pill.label')}
						description={t('run.pill.desc')}
						checked={draft.ui.showStatusPill}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, ui: { ...current.ui, showStatusPill: next } }))
						}}
					/>
					{mode === 'advanced' ? (
						<div className="ca-row">
							<div className="ca-row-text">
								<span className="ca-row-label" id="ca-scope-label">
									{t('run.scope.label')}
								</span>
								<span className="ca-row-desc">{t('run.scope.desc')}</span>
							</div>
							<div className="ca-row-control">
								<Segmented
									labelledBy="ca-scope-label"
									value={draft.sessionScope}
									options={scopeOptions}
									disabled={disabled}
									onChange={(value) => {
										onDraftChange((current) => ({
											...current,
											sessionScope: value === 'subagent' ? 'subagent' : 'all',
										}))
									}}
								/>
							</div>
						</div>
					) : null}
				</div>

				{mode === 'advanced' ? (
					<div className="ca-mt-12">
						<TagList
							id={fieldDomId('disabledWorkspaces')}
							label={t('run.workspaces.label')}
							values={draft.disabledWorkspaces}
							disabled={disabled}
							placeholder={t('run.workspaces.placeholder')}
							addLabel={t('run.workspaces.add')}
							emptyLabel={t('run.workspaces.empty')}
							hint={t('run.workspaces.hint')}
							error={errorText(t, errors, 'disabledWorkspaces')}
							inputAriaLabel={t('run.workspaces.inputAria')}
							invalidMessage={t('run.workspaces.error')}
							removeLabel={(path) => t('run.workspaces.remove', { path })}
							onChange={(values) => {
								onDraftChange((current) => ({ ...current, disabledWorkspaces: values }))
							}}
						/>
					</div>
				) : null}
			</Section>

			{mode === 'advanced' ? (
				<Section id="ca-sec-advanced" title={t('advanced.title')} subtitle={t('advanced.subtitle')}>
					<div className="ca-rows">
						<SwitchRow
							id="ca-offload-enabled"
							label={t('offload.enabled.label')}
							description={t('offload.enabled.desc')}
							checked={draft.offload.enabled}
							disabled={disabled}
							onChange={(next) => {
								onDraftChange((current) => ({ ...current, offload: { ...current.offload, enabled: next } }))
							}}
						/>
					</div>
					<div className="ca-field-grid cols-3">
						<NumberField
							id={fieldDomId('offload.thresholdTokens')}
							label={t('offload.threshold')}
							value={draft.offload.thresholdTokens}
							min={1}
							step={1000}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'offload.thresholdTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									offload: { ...current.offload, thresholdTokens: value ?? 1 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('offload.errorThresholdTokens')}
							label={t('offload.errorThreshold')}
							value={draft.offload.errorThresholdTokens}
							min={1}
							step={1000}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'offload.errorThresholdTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									offload: { ...current.offload, errorThresholdTokens: value ?? 1 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('offload.hardCharLimit')}
							label={t('offload.hardCharLimit')}
							value={draft.offload.hardCharLimit}
							min={1}
							step={1000}
							disabled={disabled}
							error={errorText(t, errors, 'offload.hardCharLimit')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									offload: { ...current.offload, hardCharLimit: value ?? 1 },
								}))
							}}
						/>
					</div>

					<div className="ca-subhead">
						<h3>{t('advanced.subhead')}</h3>
					</div>
					<div className="ca-rows">
						<SwitchRow
							id="ca-guards-protectReasoning"
							label={t('guards.protectReasoning.label')}
							description={t('guards.protectReasoning.desc')}
							checked={draft.guards.protectReasoningPrefix}
							disabled={disabled}
							onChange={(next) => {
								onDraftChange((current) => ({
									...current,
									guards: { ...current.guards, protectReasoningPrefix: next },
								}))
							}}
						/>
						<SwitchRow
							id="ca-guards-allowHeavyMerge"
							label={t('guards.allowHeavyMerge.label')}
							description={t('guards.allowHeavyMerge.desc')}
							checked={draft.allowHeavySelfMerge}
							disabled={disabled}
							onChange={(next) => {
								onDraftChange((current) => ({ ...current, allowHeavySelfMerge: next }))
							}}
						/>
					</div>
					<div className="ca-field-grid cols-3">
						<NumberField
							id={fieldDomId('triggerRatio')}
							label={t('field.triggerRatio')}
							value={draft.triggerRatio}
							min={0.1}
							step={0.05}
							inputMode="decimal"
							disabled={disabled}
							error={errorText(t, errors, 'triggerRatio')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, triggerRatio: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('growthFloorTokens')}
							label={t('field.growthFloorTokens')}
							value={draft.growthFloorTokens}
							min={0}
							step={1024}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'growthFloorTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, growthFloorTokens: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('minStepsBetweenTransitions')}
							label={t('field.minStepsBetweenTransitions')}
							value={draft.minStepsBetweenTransitions}
							min={0}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'minStepsBetweenTransitions')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, minStepsBetweenTransitions: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('maxTransitionsPerCall')}
							label={t('field.maxTransitionsPerCall')}
							value={draft.maxTransitionsPerCall}
							min={0}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'maxTransitionsPerCall')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, maxTransitionsPerCall: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('maxTransitionsPerTurn')}
							label={t('field.maxTransitionsPerTurn')}
							value={draft.maxTransitionsPerTurn}
							min={0}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'maxTransitionsPerTurn')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, maxTransitionsPerTurn: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('minShrinkRatio')}
							label={t('field.minShrinkRatio')}
							value={draft.minShrinkRatio}
							min={0}
							max={1}
							step={0.05}
							inputMode="decimal"
							disabled={disabled}
							error={errorText(t, errors, 'minShrinkRatio')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, minShrinkRatio: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('minViableShadowTokens')}
							label={t('field.minViableShadowTokens')}
							value={draft.minViableShadowTokens}
							min={0}
							step={100}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'minViableShadowTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, minViableShadowTokens: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('mergeFloorTokens')}
							label={t('field.mergeFloorTokens')}
							value={draft.mergeFloorTokens}
							min={0}
							step={1000}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'mergeFloorTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, mergeFloorTokens: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('lightLogFraction')}
							label={t('field.lightLogFraction')}
							value={draft.lightLogFraction}
							min={0}
							max={1}
							step={0.05}
							inputMode="decimal"
							disabled={disabled}
							error={errorText(t, errors, 'lightLogFraction')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, lightLogFraction: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('lightLocalCapTokens')}
							label={t('field.lightLocalCapTokens')}
							value={draft.lightLocalCapTokens}
							min={0}
							step={1024}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'lightLocalCapTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, lightLocalCapTokens: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('localShrinkRatio')}
							label={t('field.localShrinkRatio')}
							value={draft.localShrinkRatio}
							min={0}
							max={1}
							step={0.05}
							inputMode="decimal"
							disabled={disabled}
							error={errorText(t, errors, 'localShrinkRatio')}
							onChange={(value) => {
								onDraftChange((current) => ({ ...current, localShrinkRatio: value ?? 0 }))
							}}
						/>
						<NumberField
							id={fieldDomId('guards.minPrefixTokens')}
							label={t('field.guardsMinPrefixTokens')}
							value={draft.guards.minPrefixTokens}
							min={0}
							step={1024}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'guards.minPrefixTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									guards: { ...current.guards, minPrefixTokens: value ?? 0 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('guards.retainTailTokens')}
							label={t('field.guardsRetainTailTokens')}
							value={draft.guards.retainTailTokens}
							min={0}
							step={1024}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'guards.retainTailTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									guards: { ...current.guards, retainTailTokens: value ?? 0 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('guards.stopLineTokens')}
							label={t('field.guardsStopLineTokens')}
							value={draft.guards.stopLineTokens}
							min={0}
							step={1024}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'guards.stopLineTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									guards: { ...current.guards, stopLineTokens: value ?? 0 },
								}))
							}}
						/>
					</div>
				</Section>
			) : null}

			<details className="ca-folded-section">
				<summary>
					<ChevronRightIcon className="ca-chevron" />
					<h2 className="ca-section-title">{t('update.title')}</h2>
					<span className="ca-summary-note">{updateSummary}</span>
				</summary>
				<div className="ca-section-body">
					<div className="ca-rows">
						<div className="ca-row">
							<div className="ca-row-text">
								<span className="ca-row-label">{t('update.currentVersion.label')}</span>
								<span className="ca-row-desc">{t('update.currentVersion.desc')}</span>
							</div>
							<div className="ca-row-control">
								<span className="ca-tag">{formatVersion(version)}</span>
							</div>
						</div>
						<div className="ca-row">
							<div className="ca-row-text">
								<span className="ca-row-label" id="ca-update-channel-label">
									{t('update.channel.label')}
								</span>
								<span className="ca-row-desc">{t('update.channel.desc')}</span>
							</div>
							<div className="ca-row-control">
								<Segmented
									labelledBy="ca-update-channel-label"
									value={draft.update.channel}
									options={channelOptions}
									disabled={disabled}
									onChange={(value) => {
										onDraftChange((current) => ({
											...current,
											update: { ...current.update, channel: value === 'beta' ? 'beta' : 'latest' },
										}))
									}}
								/>
							</div>
						</div>
						<SwitchRow
							id="ca-update-autoCheck"
							label={t('update.autoCheck.label')}
							description={t('update.autoCheck.desc')}
							checked={draft.update.autoCheck}
							disabled={disabled}
							onChange={(next) => {
								onDraftChange((current) => ({ ...current, update: { ...current.update, autoCheck: next } }))
							}}
						/>
					</div>

					{mode === 'advanced' ? (
						<div className="ca-field-grid">
							<TextField
								id={fieldDomId('update.registry')}
								className="ca-field span-2"
								label={t('update.registry.label')}
								value={draft.update.registry}
								type="url"
								placeholder={t('update.registry.placeholder')}
								hint={t('update.registry.hint')}
								error={errorText(t, errors, 'update.registry')}
								disabled={disabled}
								onChange={(value) => {
									onDraftChange((current) => ({ ...current, update: { ...current.update, registry: value } }))
								}}
							/>
						</div>
					) : null}

					<div className="ca-row ca-mt-12">
						<div className="ca-row-text">
							<span className="ca-row-label">{t('update.check.label')}</span>
							<span className="ca-row-desc">{t('update.check.desc')}</span>
						</div>
						<div className="ca-row-control">
							<button
								type="button"
								className="ca-btn ca-btn-secondary ca-btn-sm"
								disabled={updateCheck.status === 'checking'}
								aria-busy={updateCheck.status === 'checking'}
								onClick={onCheckUpdate}
							>
								{updateCheck.status === 'checking' ? t('update.check.busy') : t('update.check.button')}
							</button>
						</div>
					</div>
					<div
						className={
							updateCheck.status === 'error'
								? 'ca-inline-result ca-mt-8 is-error'
								: 'ca-inline-result ca-mt-8'
						}
						role="status"
						aria-live="polite"
					>
						{updateResult}
					</div>
				</div>
			</details>
		</>
	)
}
