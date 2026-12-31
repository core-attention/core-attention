/**
 * Row configuration page for Core Attention (`plugins.row.config`).
 *
 * Owns the draft/baseline state machine, atomic `form.mutate` saves,
 * requiresReload notices, status/configForms fallbacks, and all host route
 * interactions (status, embedding test, update check, storage stats, debug
 * tail/clear). Tab components are presentational.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { AuditTab } from './AuditTab.js'
import { BasicTab } from './BasicTab.js'
import { RecallTab } from './RecallTab.js'
import { StatusStrip } from './StatusStrip.js'
import { CheckCircleIcon, DotIcon, Segmented, WarnIcon } from './controls.js'
import type { ConfigPageFormLike, HostServices, StatsState, TailState, TabKey } from './types.js'
import type { EmbeddingTestState, UpdateCheckState } from './types.js'
import {
	RELOAD_FIELD_HINTS,
	buildSettingsOps,
	draftsEqual,
	draftFromStatusSummary,
	fieldDomId,
	firstErrorPath,
	hasExplicitWindowOverride,
	isAdvancedField,
	isWindowCustom,
	modeFromStatusSummary,
	modeSettingsOp,
	normalizeSettings,
	restorePresetWindow,
	tabForField,
	validateDraft,
	validateEmbeddingForTest,
	embeddingTestPayload,
} from '../settings-model.js'
import type { FieldErrors, SettingsDraft, SettingsMode, SettingsPathOp } from '../settings-model.js'
import { formatError } from '../i18n.js'
import type { Translate } from '../i18n.js'
import { HostApiError, isAbortedError } from '../host-api.js'
import type { StatusResponse } from '../host-api.js'

export interface SettingsPageProps {
	view: 'summary' | 'page'
	form?: ConfigPageFormLike | undefined
	host: HostServices
	t: Translate
}

interface SettingsPageBodyProps {
	form?: ConfigPageFormLike | undefined
	host: HostServices
	t: Translate
}

type Notice =
	| { kind: 'saved'; immediate: boolean }
	| { kind: 'restored' }
	| { kind: 'error'; message: string }
	| { kind: 'validation' }
	| null

const TAB_ORDER: readonly TabKey[] = ['basic', 'recall', 'audit']

/** Inline apiKey is write-only: drop it after a successful save or no-op save. */
function stripInlineApiKey(draft: SettingsDraft): SettingsDraft {
	if (draft.recall.embedding.apiKey === '') return draft
	return {
		...draft,
		recall: {
			...draft.recall,
			embedding: { ...draft.recall.embedding, apiKey: '' },
		},
	}
}

function toHostError(error: unknown): { code: string; message: string } {
	if (error instanceof HostApiError) return { code: error.code, message: error.message }
	if (error instanceof Error) return { code: 'unavailable', message: error.message }
	return { code: 'unavailable', message: String(error) }
}

function SettingsPageBody({ form: propForm, host, t }: SettingsPageBodyProps): ReactNode {
	const subscribeFallback = useCallback(
		(listener: () => void) => host.fallback.subscribe(listener),
		[host],
	)
	const getFallbackSnapshot = useCallback(() => host.fallback.getSnapshot(), [host])
	const fallbackSnapshot = useSyncExternalStore(subscribeFallback, getFallbackSnapshot, getFallbackSnapshot)
	const snapshot = propForm !== undefined ? propForm.state : fallbackSnapshot
	const mutateForm = useCallback(
		(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<boolean> =>
			propForm !== undefined
				? propForm.mutate(ops, expectedRevision)
				: host.fallback.mutate(ops, expectedRevision),
		[propForm, host],
	)

	const mountedRef = useRef(true)
	const controllersRef = useRef<Set<AbortController>>(new Set())
	const beginRequest = useCallback((): AbortController => {
		const controller = new AbortController()
		controllersRef.current.add(controller)
		return controller
	}, [])
	const endRequest = useCallback((controller: AbortController): void => {
		controllersRef.current.delete(controller)
	}, [])

	/* ---------- status ---------- */

	const [hostStatus, setHostStatus] = useState<
		| { status: 'loading' }
		| { status: 'ready'; data: StatusResponse }
		| { status: 'error'; message: string }
	>({ status: 'loading' })
	const [reloadFields, setReloadFields] = useState<string[]>([])
	const statusControllerRef = useRef<AbortController | null>(null)

	const loadStatus = useCallback(
		async (silent = false): Promise<StatusResponse | null> => {
			statusControllerRef.current?.abort()
			const controller = beginRequest()
			statusControllerRef.current = controller
			if (!silent) setHostStatus({ status: 'loading' })
			try {
				const data = await host.api.status({ signal: controller.signal })
				if (controller.signal.aborted || !mountedRef.current) return null
				setHostStatus({ status: 'ready', data })
				setReloadFields(Array.isArray(data.requiresReload) ? [...data.requiresReload] : [])
				return data
			} catch (error) {
				if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return null
				const message = error instanceof Error ? error.message : String(error)
				if (!silent) setHostStatus({ status: 'error', message })
				return null
			} finally {
				endRequest(controller)
				if (statusControllerRef.current === controller) statusControllerRef.current = null
			}
		},
		[beginRequest, endRequest, host.api],
	)

	useEffect(() => {
		mountedRef.current = true
		void loadStatus(false)
		return () => {
			mountedRef.current = false
			for (const controller of controllersRef.current) {
				try {
					controller.abort()
				} catch {
					// ignore abort failures
				}
			}
			controllersRef.current.clear()
		}
	}, [loadStatus])

	/* ---------- draft/baseline sync ---------- */

	const formReady = snapshot.status === 'ready' && snapshot.value !== undefined && snapshot.value !== null
	const formLoading = snapshot.status === 'loading'
	const normalized = useMemo(
		() => (formReady ? normalizeSettings(snapshot.value) : null),
		[formReady, snapshot.value],
	)

	const [draftState, setDraftState] = useState<SettingsDraft | null>(null)
	const [baseline, setBaseline] = useState<SettingsDraft | null>(null)
	const [userLayer, setUserLayer] = useState<unknown>(undefined)
	const [windowResetRequested, setWindowResetRequested] = useState(false)
	const [externalChanged, setExternalChanged] = useState(false)
	const draftRef = useRef<SettingsDraft | null>(draftState)
	const baselineRef = useRef<SettingsDraft | null>(baseline)
	draftRef.current = draftState
	baselineRef.current = baseline

	useEffect(() => {
		if (normalized === null) return
		const next = normalized.draft
		const previousDraft = draftRef.current
		const previousBaseline = baselineRef.current
		if (
			previousDraft === null ||
			previousBaseline === null ||
			draftsEqual(previousDraft, previousBaseline) ||
			draftsEqual(previousDraft, next)
		) {
			setDraftState(next)
			setBaseline(next)
			setWindowResetRequested(false)
			setExternalChanged(false)
			return
		}
		const baselineChanged = !draftsEqual(previousBaseline, next)
		setBaseline(next)
		if (baselineChanged) setExternalChanged(true)
	}, [normalized])

	useEffect(() => {
		setUserLayer(snapshot.user)
	}, [snapshot.user])

	/* ---------- tabs / mode ---------- */

	const [activeTab, setActiveTab] = useState<TabKey>('basic')
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

	const [mode, setMode] = useState<SettingsMode>('simple')
	const [modeError, setModeError] = useState<string | null>(null)
	const modeInitializedRef = useRef(false)

	useEffect(() => {
		if (modeInitializedRef.current) return
		const initial =
			formReady && normalized !== null
				? normalized.settingsMode
				: hostStatus.status === 'ready'
					? modeFromStatusSummary(hostStatus.data.effectiveSettings)
					: null
		if (initial === null) return
		modeInitializedRef.current = true
		setMode(initial)
	}, [formReady, normalized, hostStatus])

	/* ---------- saving / notices / timers ---------- */

	const [saving, setSaving] = useState(false)
	const savingRef = useRef(false)
	const editVersionRef = useRef(0)
	const [notice, setNotice] = useState<Notice>(null)
	const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	const clearNoticeTimer = useCallback((): void => {
		if (noticeTimerRef.current !== null) {
			clearTimeout(noticeTimerRef.current)
			noticeTimerRef.current = null
		}
	}, [])

	const setNoticeTransient = useCallback(
		(next: Notice, ms = 2500): void => {
			clearNoticeTimer()
			setNotice(next)
			if (next !== null && ms > 0) {
				noticeTimerRef.current = setTimeout(() => {
					noticeTimerRef.current = null
					if (mountedRef.current) setNotice(null)
				}, ms)
			}
		},
		[clearNoticeTimer],
	)

	useEffect(() => {
		return () => {
			if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
		}
	}, [])

	/* ---------- active draft / read-only derivation ---------- */

	const statusDraft = useMemo(() => {
		if (formReady || hostStatus.status !== 'ready') return null
		return draftFromStatusSummary(hostStatus.data.effectiveSettings)
	}, [formReady, hostStatus])

	const activeDraft = formReady ? draftState : statusDraft
	const activeBaseline = formReady ? baseline : statusDraft
	const readOnly = !(formReady && snapshot.writable)
	const readOnlyReasonKey = !formReady
		? 'status.readonlyReason.unavailable'
		: !snapshot.writable
			? 'status.readonlyReason.writable'
			: null
	const lockedControls = readOnly || saving

	const effectiveDirty =
		formReady && activeDraft !== null && activeBaseline !== null
			? !draftsEqual(activeDraft, activeBaseline) ||
				(windowResetRequested && hasExplicitWindowOverride(userLayer))
			: false

	const errors: FieldErrors = useMemo(
		() => (activeDraft !== null ? validateDraft(activeDraft) : {}),
		[activeDraft],
	)
	const customWindow = activeDraft !== null ? isWindowCustom(activeDraft, userLayer, windowResetRequested) : false
	const debugEnabled = activeDraft !== null && activeDraft.debug.enabled

	const hasApiKey = useMemo(() => {
		if (hostStatus.status !== 'ready') return false
		const settings = hostStatus.data.effectiveSettings as {
			recall?: { embedding?: { hasApiKey?: unknown } }
		}
		return settings?.recall?.embedding?.hasApiKey === true
	}, [hostStatus])

	/* ---------- storage stats ---------- */

	const [stats, setStats] = useState<StatsState>({ status: 'idle' })
	const statsControllerRef = useRef<AbortController | null>(null)

	const loadStats = useCallback(
		async (silent = false): Promise<void> => {
			statsControllerRef.current?.abort()
			const controller = beginRequest()
			statsControllerRef.current = controller
			if (!silent) setStats({ status: 'loading' })
			try {
				const data = await host.api.storageStats({ signal: controller.signal })
				if (controller.signal.aborted || !mountedRef.current) return
				setStats({ status: 'ready', data })
			} catch (error) {
				if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return
				const { code, message } = toHostError(error)
				setStats({ status: 'error', message: formatError('route', code, message, t) })
			} finally {
				endRequest(controller)
				if (statsControllerRef.current === controller) statsControllerRef.current = null
			}
		},
		[beginRequest, endRequest, host.api, t],
	)

	useEffect(() => {
		if (!debugEnabled) return
		void loadStats(false)
	}, [debugEnabled, loadStats])

	const resolvedDebugPath = useMemo(() => {
		if (stats.status === 'ready' && stats.data.debug && typeof stats.data.debug.resolvedPath === 'string') {
			return stats.data.debug.resolvedPath
		}
		if (hostStatus.status === 'ready' && typeof hostStatus.data.resolvedPaths?.debug === 'string') {
			return hostStatus.data.resolvedPaths.debug
		}
		return ''
	}, [stats, hostStatus])

	/* ---------- debug tail / clear / copy ---------- */

	const [tailOpen, setTailOpen] = useState(false)
	const [tail, setTail] = useState<TailState>({ status: 'idle' })
	const tailControllerRef = useRef<AbortController | null>(null)

	const loadTail = useCallback(async (): Promise<void> => {
		tailControllerRef.current?.abort()
		const controller = beginRequest()
		tailControllerRef.current = controller
		setTail({ status: 'loading' })
		try {
			const data = await host.api.debugTail(50, { signal: controller.signal })
			if (controller.signal.aborted || !mountedRef.current) return
			setTail({ status: 'ready', lines: Array.isArray(data.lines) ? data.lines : [] })
		} catch (error) {
			if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return
			const { code, message } = toHostError(error)
			setTail({ status: 'error', message: formatError('route', code, message, t) })
		} finally {
			endRequest(controller)
			if (tailControllerRef.current === controller) tailControllerRef.current = null
		}
	}, [beginRequest, endRequest, host.api, t])

	const toggleTail = useCallback((): void => {
		if (tailOpen) {
			tailControllerRef.current?.abort()
			setTailOpen(false)
			return
		}
		setTailOpen(true)
		void loadTail()
	}, [tailOpen, loadTail])

	const [clearConfirm, setClearConfirm] = useState(false)
	const [clearing, setClearing] = useState(false)
	const [clearError, setClearError] = useState<string | null>(null)
	const [clearDone, setClearDone] = useState(false)
	const clearControllerRef = useRef<AbortController | null>(null)

	const confirmClear = useCallback(async (): Promise<void> => {
		if (clearing) return
		setClearing(true)
		setClearError(null)
		setClearDone(false)
		const controller = beginRequest()
		clearControllerRef.current = controller
		try {
			await host.api.debugClear({ signal: controller.signal })
			if (controller.signal.aborted || !mountedRef.current) return
			setClearing(false)
			setClearConfirm(false)
			setClearDone(true)
			tailControllerRef.current?.abort()
			setTailOpen(false)
			setTail({ status: 'idle' })
			void loadStats(true)
		} catch (error) {
			if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return
			setClearing(false)
			const { code, message } = toHostError(error)
			setClearError(formatError('route', code, message, t))
		} finally {
			endRequest(controller)
			if (clearControllerRef.current === controller) clearControllerRef.current = null
		}
	}, [clearing, beginRequest, endRequest, host.api, t, loadStats])

	const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
	const copyPath = useCallback(async (): Promise<void> => {
		if (resolvedDebugPath === '') return
		let ok = false
		try {
			ok = await host.copyText(resolvedDebugPath)
		} catch {
			ok = false
		}
		if (!mountedRef.current) return
		setCopyState(ok ? 'copied' : 'failed')
		if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
		copyTimerRef.current = setTimeout(() => {
			copyTimerRef.current = null
			if (mountedRef.current) setCopyState('idle')
		}, 1500)
	}, [resolvedDebugPath, host])

	/* ---------- embedding test ---------- */

	const [embeddingTest, setEmbeddingTest] = useState<EmbeddingTestState>({ status: 'idle' })
	const embeddingControllerRef = useRef<AbortController | null>(null)

	const focusField = useCallback((path: string): void => {
		const targetPath = path === 'window' ? 'window.coreMemory' : path
		setActiveTab(tabForField(path))
		if (isAdvancedField(path)) setMode('advanced')
		if (typeof document === 'undefined') return
		setTimeout(() => {
			const element = document.getElementById(fieldDomId(targetPath))
			if (element !== null && typeof (element as HTMLElement).focus === 'function') {
				;(element as HTMLElement).focus()
				if (typeof element.scrollIntoView === 'function') {
					element.scrollIntoView({ block: 'center' })
				}
			}
		}, 0)
	}, [])

	const runEmbeddingTest = useCallback(async (): Promise<void> => {
		if (activeDraft === null || embeddingTest.status === 'testing') return
		const invalid = validateEmbeddingForTest(activeDraft)
		if (invalid !== null) {
			setEmbeddingTest({ status: 'error', message: t(invalid.errorKey) })
			focusField(invalid.field)
			return
		}
		embeddingControllerRef.current?.abort()
		const controller = beginRequest()
		embeddingControllerRef.current = controller
		setEmbeddingTest({ status: 'testing' })
		try {
			const result = await host.api.embeddingTest(embeddingTestPayload(activeDraft), {
				signal: controller.signal,
				timeoutMs: Math.min(15000, Math.max(10000, activeDraft.recall.embedding.timeoutMs + 1000)),
			})
			if (controller.signal.aborted || !mountedRef.current) return
			if (result.ok) {
				setEmbeddingTest({
					status: 'success',
					latencyMs: result.latencyMs,
					dimension: result.dimension,
					model: result.model,
				})
			} else {
				setEmbeddingTest({
					status: 'error',
					message: formatError('embedding', result.error.code, result.error.message, t),
				})
			}
		} catch (error) {
			if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return
			const { code, message } = toHostError(error)
			setEmbeddingTest({ status: 'error', message: formatError('route', code, message, t) })
		} finally {
			endRequest(controller)
			if (embeddingControllerRef.current === controller) embeddingControllerRef.current = null
		}
	}, [activeDraft, embeddingTest.status, beginRequest, endRequest, host.api, t, focusField])

	/* ---------- update check ---------- */

	const [updateCheck, setUpdateCheck] = useState<UpdateCheckState>({ status: 'idle' })
	const updateControllerRef = useRef<AbortController | null>(null)

	const runUpdateCheck = useCallback(async (): Promise<void> => {
		if (activeDraft === null) return
		updateControllerRef.current?.abort()
		const controller = beginRequest()
		updateControllerRef.current = controller
		setUpdateCheck({ status: 'checking' })
		try {
			const result = await host.api.updateCheck(
				{
					channel: activeDraft.update.channel,
					registry: activeDraft.update.registry.trim(),
					force: true,
				},
				{ signal: controller.signal },
			)
			if (controller.signal.aborted || !mountedRef.current) return
			if (result.error !== undefined) {
				setUpdateCheck({
					status: 'error',
					message: formatError('update', result.error.code, result.error.message, t),
				})
			} else {
				setUpdateCheck({ status: 'success', result })
			}
		} catch (error) {
			if (controller.signal.aborted || isAbortedError(error) || !mountedRef.current) return
			const { code, message } = toHostError(error)
			setUpdateCheck({ status: 'error', message: formatError('route', code, message, t) })
		} finally {
			endRequest(controller)
			if (updateControllerRef.current === controller) updateControllerRef.current = null
		}
	}, [activeDraft, beginRequest, endRequest, host.api, t])

	/* ---------- draft actions / mode / save / reset ---------- */

	const changeDraft = useCallback(
		(updater: (draft: SettingsDraft) => SettingsDraft, options?: { windowReset?: boolean }): void => {
			if (!formReady || !snapshot.writable || savingRef.current) return
			setDraftState((current) => (current === null ? current : updater(current)))
			if (options?.windowReset !== undefined) setWindowResetRequested(options.windowReset)
			editVersionRef.current += 1
			clearNoticeTimer()
			setNotice(null)
		},
		[formReady, snapshot.writable, clearNoticeTimer],
	)

	const handleRestorePreset = useCallback((): void => {
		if (!formReady || !snapshot.writable || savingRef.current) return
		setDraftState((current) => (current === null ? current : restorePresetWindow(current)))
		setWindowResetRequested(true)
		editVersionRef.current += 1
		clearNoticeTimer()
		setNotice(null)
	}, [formReady, snapshot.writable, clearNoticeTimer])

	const changeMode = useCallback(
		async (next: SettingsMode): Promise<void> => {
			if (next === mode || savingRef.current) return
			setMode(next)
			setModeError(null)
			if (!formReady || !snapshot.writable) return
			try {
				const accepted = await mutateForm([modeSettingsOp(next)])
				if (!accepted && mountedRef.current) setModeError(t('mode.saveError'))
			} catch (error) {
				if (!isAbortedError(error) && mountedRef.current) setModeError(t('mode.saveError'))
			}
		},
		[mode, formReady, snapshot.writable, mutateForm, t],
	)

	const handleReset = useCallback((): void => {
		if (!formReady || !snapshot.writable || savingRef.current) return
		const next = baselineRef.current
		if (next === null) return
		clearNoticeTimer()
		setDraftState(next)
		setWindowResetRequested(false)
		setExternalChanged(false)
		editVersionRef.current += 1
		setNoticeTransient({ kind: 'restored' }, 2000)
	}, [formReady, snapshot.writable, clearNoticeTimer, setNoticeTransient])

	const handleSave = useCallback(async (): Promise<void> => {
		if (savingRef.current) return
		if (!formReady || !snapshot.writable || draftState === null || baseline === null) return
		clearNoticeTimer()
		const validationErrors = validateDraft(draftState)
		const firstError = firstErrorPath(validationErrors)
		if (firstError !== null) {
			setNotice({ kind: 'validation' })
			focusField(firstError)
			return
		}
		const ops = buildSettingsOps({
			baseline,
			draft: draftState,
			rawValue: normalized !== null ? { preset: normalized.rawPreset } : undefined,
			userLayer,
			windowResetRequested,
		})
		if (ops.length === 0) {
			const cleaned = stripInlineApiKey(draftState)
			setDraftState(cleaned)
			setBaseline(cleaned)
			setWindowResetRequested(false)
			setExternalChanged(false)
			setNoticeTransient({ kind: 'saved', immediate: true }, 2000)
			return
		}
		savingRef.current = true
		const saveEditVersion = editVersionRef.current
		setSaving(true)
		setNotice(null)
		let accepted = false
		let failureReason: string | null = null
		try {
			accepted = await mutateForm(ops, snapshot.revision)
		} catch (error) {
			if (isAbortedError(error)) {
				savingRef.current = false
				if (mountedRef.current) setSaving(false)
				return
			}
			if (error instanceof HostApiError) {
				failureReason = formatError('route', error.code, error.message, t)
			} else {
				failureReason = error instanceof Error && error.message !== '' ? error.message : null
			}
		}
		savingRef.current = false
		if (!mountedRef.current) return
		setSaving(false)
		if (!accepted) {
			setNotice({
				kind: 'error',
				message: failureReason !== null ? t('save.error', { reason: failureReason }) : t('save.error.conflict'),
			})
			return
		}
		// Clear the write-only inline key entry once the Host accepted it.
		const savedDraft = stripInlineApiKey(draftState)
		setDraftState(savedDraft)
		setBaseline(savedDraft)
		setWindowResetRequested(false)
		setExternalChanged(false)
		if (ops.some((op) => op.path[0] === 'window')) setUserLayer(undefined)
		setNotice({ kind: 'saved', immediate: false })
		if (debugEnabled) void loadStats(true)
		const refreshed = await loadStatus(true)
		if (!mountedRef.current || editVersionRef.current !== saveEditVersion) return
		if (refreshed === null) return
		const pendingReload = Array.isArray(refreshed.requiresReload) ? refreshed.requiresReload : []
		if (pendingReload.length === 0) {
			setNoticeTransient({ kind: 'saved', immediate: true }, 2000)
		}
	
	}, [
		formReady,
		snapshot.writable,
		snapshot.revision,
		draftState,
		baseline,
		clearNoticeTimer,
		focusField,
		normalized,
		userLayer,
		windowResetRequested,
		setNoticeTransient,
		mutateForm,
		t,
		debugEnabled,
		loadStats,
		loadStatus,
	])

	const retryStatus = useCallback((): void => {
		void loadStatus(false)
	}, [loadStatus])

	const openBundle = useCallback((): boolean => host.openBundle(), [host])

	/* ---------- render ---------- */

	const showSkeleton =
		formLoading ||
		(formReady && (draftState === null || baseline === null)) ||
		(!formReady && !formLoading && hostStatus.status === 'loading')

	if (showSkeleton) {
		return (
			<div className="ca-root" aria-busy="true" aria-label={t('loading.config')}>
				<StatusStrip t={t} status={hostStatus} readOnly={false} onRetry={retryStatus} />
				<div className="ca-view-bar">
					<div className="ca-tabs" role="tablist" aria-label={t('tabs.aria')}>
						<span className="ca-tab-btn" aria-hidden="true">
							{t('tabs.basic')}
						</span>
						<span className="ca-tab-btn" aria-hidden="true">
							{t('tabs.recall')}
						</span>
						<span className="ca-tab-btn" aria-hidden="true">
							{t('tabs.audit')}
						</span>
					</div>
				</div>
				<div className="ca-section">
					<span className="ca-skeleton-line w-40" />
					<span className="ca-skeleton-line w-80" />
					<div className="ca-skeleton-card-row">
						{Array.from({ length: 4 }, (_, index) => (
							<span className="ca-skeleton-card" key={index} />
						))}
					</div>
					<span className="ca-skeleton-line w-60 ca-mt-12" />
				</div>
				<div className="ca-skeleton-block">
					<span className="ca-skeleton-line w-40" />
					<span className="ca-skeleton-line w-60" />
				</div>
			</div>
		)
	}

	if (activeDraft === null || activeBaseline === null) {
		return (
			<div className="ca-root">
				<StatusStrip t={t} status={hostStatus} readOnly onRetry={retryStatus} />
				<div className="ca-readonly-banner" role="status">
					<WarnIcon />
					<span>{t('status.readonlyReason.unavailable')}</span>
				</div>
				<div className="ca-inline-result is-error" role="status">
					<span>{t('status.error')}</span>
					<button type="button" className="ca-link-btn" onClick={retryStatus}>
						{t('status.retry')}
					</button>
				</div>
			</div>
		)
	}

	const selectTab = (key: TabKey, focus = false): void => {
		setActiveTab(key)
		if (!focus) return
		setTimeout(() => {
			const index = TAB_ORDER.indexOf(key)
			if (index >= 0) tabRefs.current[index]?.focus()
		}, 0)
	}

	const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
		let nextIndex: number | null = null
		if (event.key === 'ArrowRight') nextIndex = (index + 1) % TAB_ORDER.length
		else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length
		else if (event.key === 'Home') nextIndex = 0
		else if (event.key === 'End') nextIndex = TAB_ORDER.length - 1
		if (nextIndex === null) return
		event.preventDefault()
		selectTab(TAB_ORDER[nextIndex]!, true)
	}

	let noticeText: string
	let noticeTone: 'neutral' | 'success' | 'error' = 'neutral'
	if (saving) {
		noticeText = t('save.saving')
	} else if (notice?.kind === 'saved') {
		noticeText = notice.immediate ? t('save.savedImmediate') : t('save.saved')
		noticeTone = 'success'
	} else if (notice?.kind === 'restored') {
		noticeText = t('save.restored')
	} else if (notice?.kind === 'validation') {
		noticeText = t('save.error.validation')
		noticeTone = 'error'
	} else if (notice?.kind === 'error') {
		noticeText = notice.message
		noticeTone = 'error'
	} else if (effectiveDirty) {
		noticeText = t('save.dirty')
	} else {
		noticeText = t('save.idle')
	}
	const noticeClass =
		noticeTone === 'success'
			? 'ca-save-status is-success'
			: noticeTone === 'error'
				? 'ca-save-status is-error'
				: 'ca-save-status'

	const reloadReasonText =
		reloadFields.length > 0
			? Array.from(
					new Set(reloadFields.map((field) => t(RELOAD_FIELD_HINTS[field] ?? 'save.reloadReason'))),
				).join(' ')
			: ''

	return (
		<div className="ca-root" data-mode={mode} data-readonly={readOnly ? 'true' : 'false'}>
			<StatusStrip t={t} status={hostStatus} readOnly={readOnly} onRetry={retryStatus} />
			{readOnlyReasonKey !== null ? (
				<div className="ca-readonly-banner" role="status">
					<WarnIcon />
					<span>{t(readOnlyReasonKey)}</span>
				</div>
			) : null}

			<div className="ca-view-bar">
				<div className="ca-tabs" role="tablist" aria-label={t('tabs.aria')}>
					{TAB_ORDER.map((key, index) => {
						const selected = activeTab === key
						return (
							<button
								key={key}
								ref={(element) => {
									tabRefs.current[index] = element
								}}
								id={`ca-tab-${key}`}
								type="button"
								role="tab"
								className="ca-tab-btn"
								aria-selected={selected}
								aria-controls={`ca-panel-${key}`}
								tabIndex={selected ? 0 : -1}
								onClick={() => {
									selectTab(key)
								}}
								onKeyDown={(event) => {
									onTabKeyDown(event, index)
								}}
							>
								{t(`tabs.${key}`)}
							</button>
						)
					})}
				</div>
				<div className="ca-mode-control">
					<span className="ca-mode-label" id="ca-mode-label">
						{t('mode.label')}
					</span>
					<Segmented
						labelledBy="ca-mode-label"
						value={mode}
						options={[
							{ value: 'simple', label: t('mode.simple') },
							{ value: 'advanced', label: t('mode.advanced') },
						]}
						disabled={saving}
						onChange={(value) => {
							void changeMode(value === 'advanced' ? 'advanced' : 'simple')
						}}
					/>
				</div>
			</div>
			{mode === 'simple' ? <p className="ca-simple-hint">{t('mode.hint')}</p> : null}
			{modeError !== null ? (
				<p className="ca-mode-error" role="status">
					{modeError}
				</p>
			) : null}

			<div
				className="ca-tab-panel"
				id="ca-panel-basic"
				role="tabpanel"
				aria-labelledby="ca-tab-basic"
				hidden={activeTab !== 'basic'}
			>
				<BasicTab
					t={t}
					draft={activeDraft}
					mode={mode}
					disabled={lockedControls}
					errors={errors}
					customWindow={customWindow}
					onDraftChange={changeDraft}
					onRestorePreset={handleRestorePreset}
					status={hostStatus}
					updateCheck={updateCheck}
					onCheckUpdate={() => {
						void runUpdateCheck()
					}}
					onOpenBundle={openBundle}
				/>
			</div>
			<div
				className="ca-tab-panel"
				id="ca-panel-recall"
				role="tabpanel"
				aria-labelledby="ca-tab-recall"
				hidden={activeTab !== 'recall'}
			>
				<RecallTab
					t={t}
					draft={activeDraft}
					mode={mode}
					disabled={lockedControls}
					errors={errors}
					hasApiKey={hasApiKey}
					embeddingTest={embeddingTest}
					onDraftChange={changeDraft}
					onTestEmbedding={() => {
						void runEmbeddingTest()
					}}
				/>
			</div>
			<div
				className="ca-tab-panel"
				id="ca-panel-audit"
				role="tabpanel"
				aria-labelledby="ca-tab-audit"
				hidden={activeTab !== 'audit'}
			>
				<AuditTab
					t={t}
					draft={activeDraft}
					mode={mode}
					disabled={lockedControls}
					errors={errors}
					status={hostStatus}
					stats={stats}
					tailOpen={tailOpen}
					tail={tail}
					clearConfirm={clearConfirm}
					clearing={clearing}
					clearError={clearError}
					clearDone={clearDone}
					copyState={copyState}
					resolvedDebugPath={resolvedDebugPath}
					onDraftChange={changeDraft}
					onRetryStats={() => {
						void loadStats(false)
					}}
					onToggleTail={toggleTail}
					onRetryTail={() => {
						void loadTail()
					}}
					onRequestClear={() => {
						setClearConfirm(true)
						setClearError(null)
						setClearDone(false)
					}}
					onCancelClear={() => {
						setClearConfirm(false)
						setClearError(null)
					}}
					onConfirmClear={() => {
						void confirmClear()
					}}
					onCopyPath={() => {
						void copyPath()
					}}
				/>
			</div>

			{externalChanged && effectiveDirty ? (
				<div className="ca-external-banner" role="status">
					<WarnIcon />
					<span>{t('save.externalChanged')}</span>
				</div>
			) : null}

			{reloadFields.length > 0 ? (
				<div className="ca-reload-banner" role="status">
					<WarnIcon />
					<div>
						<span>{t('save.reloadBanner')}</span>
						<div className="ca-reload-fields">
							{reloadFields.map((field) => (
								<code className="ca-code-chip" key={field}>
									{field}
								</code>
							))}
						</div>
						<div>{reloadReasonText}</div>
					</div>
				</div>
			) : null}

			<div className="ca-save-bar">
				<div className={noticeClass} role="status" aria-live="polite">
					{noticeTone === 'success' ? (
						<CheckCircleIcon />
					) : noticeTone === 'error' ? (
						<WarnIcon />
					) : (
						<DotIcon />
					)}
					<span>{noticeText}</span>
				</div>
				<div className="ca-save-actions">
					<button
						type="button"
						className="ca-btn ca-btn-ghost"
						disabled={!effectiveDirty || lockedControls}
						onClick={handleReset}
					>
						{t('save.reset')}
					</button>
					<button
						type="button"
						className="ca-btn ca-btn-primary"
						disabled={!effectiveDirty || lockedControls}
						aria-busy={saving}
						onClick={() => {
							void handleSave()
						}}
					>
						{saving ? t('save.buttonBusy') : t('save.button')}
					</button>
				</div>
			</div>
			{readOnly ? <p className="ca-hint">{t('save.readonlyHint')}</p> : null}
		</div>
	)
}

export function SettingsPage(props: SettingsPageProps): ReactNode {
	if (props.view !== 'page') {
		return <span className="ca-summary">{props.t('summary')}</span>
	}
	return <SettingsPageBody form={props.form} host={props.host} t={props.t} />
}
