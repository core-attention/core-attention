/**
 * Runtime status pill slot registration and container.
 *
 * Registers `conversation.composer.dock` entry `core-attention-status` (list,
 * order 10, locale `core-attention`) without touching other slot entries.
 * The container resolves `ui.showStatusPill` from the configForms fallback
 * (host `/status` ui as fallback, default visible), subscribes to standard
 * session hooks when present, and mounts the pill + portal popover only while
 * a session id exists and the pill is visible.
 */
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ComponentType, ReactNode, RefObject } from 'react'
import type { HostServices } from '../components/types.js'
import { LOCALE_NAMESPACE } from '../i18n.js'
import type { Translate } from '../i18n.js'
import { StatusPill } from './StatusPill.js'
import { StatusPopover } from './StatusPopover.js'
import { explicitShowStatusPill, readShowStatusPill } from './pill-model.js'
import { useSessionStatus } from './useSessionStatus.js'

export const PILL_SLOT_NAME = 'conversation.composer.dock'
export const PILL_ENTRY_ID = 'core-attention-status'
export const PILL_ENTRY_ORDER = 10

interface SessionSnapshotLike {
	running?: boolean
	openState?: string
	removed?: boolean
}

interface SessionStatusLike {
	running?: boolean
	pendingInteraction?: unknown
}

type SessionSelectorHook = (selector: (snapshot: SessionSnapshotLike) => unknown) => unknown
type SessionStatusSelectorHook = (
	selector: (snapshot: ReadonlyMap<string, SessionStatusLike>) => unknown,
) => unknown

export interface DockPillProps {
	sessionId?: string
	t?: Translate
	useSession?: SessionSelectorHook
	useSessionStatus?: SessionStatusSelectorHook
}

interface PillEntryInternalProps extends DockPillProps {
	host: HostServices
	fallbackT: Translate
}

interface PillSlotsLike {
	inject(name: string, callback: () => unknown): unknown
	register(options: Record<string, unknown>, component: unknown): unknown
	entries?(name: string): unknown
}

const selectSessionSnapshot = (snapshot: SessionSnapshotLike): SessionSnapshotLike => snapshot
const selectSessionStatusMap = (
	snapshot: ReadonlyMap<string, SessionStatusLike>,
): ReadonlyMap<string, SessionStatusLike> => snapshot

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

function statusForSession(map: unknown, sessionId: string): SessionStatusLike | undefined {
	const record = asRecord(map)
	if (record === undefined || typeof record.get !== 'function') return undefined
	try {
		const value = (record as { get(key: string): unknown }).get(sessionId)
		const status = asRecord(value)
		return status === undefined ? undefined : (status as SessionStatusLike)
	} catch {
		return undefined
	}
}

function PillRuntime({
	sessionId,
	host,
	version,
	t,
	activityKey,
}: {
	sessionId: string
	host: HostServices
	version: string | null
	t: Translate
	activityKey: string | undefined
}): ReactNode {
	const [open, setOpen] = useState(false)
	const anchorRef = useRef<HTMLDivElement | null>(null)
	const buttonRef = useRef<HTMLButtonElement | null>(null)
	const rawId = useId()
	const baseId = `ca-pill-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
	const popoverId = `${baseId}-popover`
	const titleId = `${baseId}-title`

	const { view, loading, error, refresh, applyControlResult, patchView } = useSessionStatus({
		sessionId,
		api: host.api,
		enabled: true,
		popoverOpen: open,
		activityKey,
	})

	const closePopover = useCallback((returnFocus: boolean): void => {
		setOpen(false)
		if (!returnFocus) return
		const focusPill = (): void => {
			buttonRef.current?.focus()
		}
		if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
			window.requestAnimationFrame(focusPill)
		} else {
			setTimeout(focusPill, 0)
		}
	}, [])

	const toggle = useCallback((): void => {
		setOpen((previous) => !previous)
	}, [])

	const retry = useCallback((): void => {
		void refresh()
	}, [refresh])

	return (
		<>
			<StatusPill
				view={view}
				loading={loading}
				error={error}
				open={open}
				popoverId={popoverId}
				anchorRef={anchorRef}
				buttonRef={buttonRef}
				t={t}
				onToggle={toggle}
				onRetry={retry}
			/>
			{open ? (
				<StatusPopover
					anchorRef={anchorRef as RefObject<HTMLDivElement | null>}
					popoverId={popoverId}
					titleId={titleId}
					sessionId={sessionId}
					view={view}
					loading={loading}
					error={error}
					host={host}
					version={version}
					t={t}
					onClose={closePopover}
					onRetry={retry}
					applyControlResult={applyControlResult}
					patchView={patchView}
					refresh={refresh}
				/>
			) : null}
		</>
	)
}

function PillRoot({
	sessionId,
	host,
	fallbackT,
	activityKey,
}: {
	sessionId: string
	host: HostServices
	fallbackT: Translate
	activityKey: string | undefined
}): ReactNode {
	const subscribe = useCallback((listener: () => void) => host.fallback.subscribe(listener), [host])
	const getSnapshot = useCallback(() => host.fallback.getSnapshot(), [host])
	const formSnapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

	const [hostStatus, setHostStatus] = useState<{ version: string | null; show: boolean | undefined }>({
		version: null,
		show: undefined,
	})

	const configShow = explicitShowStatusPill(formSnapshot)
	const show = readShowStatusPill(formSnapshot, hostStatus.show)
	const needsStatus = configShow !== false

	useEffect(() => {
		if (!needsStatus) return
		let cancelled = false
		const controller = new AbortController()
		host.api
			.status({ signal: controller.signal })
			.then((data) => {
				if (cancelled || controller.signal.aborted) return
				setHostStatus({
					version: typeof data?.version === 'string' && data.version.trim() !== '' ? data.version.trim() : null,
					show:
						data !== null &&
						data !== undefined &&
						data.ui !== undefined &&
						typeof data.ui?.showStatusPill === 'boolean'
							? data.ui.showStatusPill
							: undefined,
				})
			})
			.catch(() => {
				// Host status is optional here: version stays unknown and visibility defaults to on.
			})
		return () => {
			cancelled = true
			controller.abort()
		}
	}, [host, needsStatus])

	if (!show) return null
	return <PillRuntime sessionId={sessionId} host={host} version={hostStatus.version} t={fallbackT} activityKey={activityKey} />
}

function ObservedPill({
	sessionId,
	t,
	host,
	useSession,
	useSessionStatus: useSessionStatusHook,
}: {
	sessionId: string
	t: Translate
	host: HostServices
	useSession: SessionSelectorHook
	useSessionStatus: SessionStatusSelectorHook
}): ReactNode {
	const sessionRaw = useSession(selectSessionSnapshot)
	const statusMap = useSessionStatusHook(selectSessionStatusMap)
	const session = asRecord(sessionRaw) as SessionSnapshotLike | undefined
	const status = statusForSession(statusMap, sessionId)
	const activityKey = [
		session?.running === true ? 'running' : 'idle',
		typeof session?.openState === 'string' ? session.openState : '',
		session?.removed === true ? 'removed' : 'present',
		status?.running === true ? 'running' : 'idle',
		status?.pendingInteraction !== undefined && status?.pendingInteraction !== null ? 'pending' : 'clear',
	].join('|')
	return <PillRoot sessionId={sessionId} host={host} fallbackT={t} activityKey={activityKey} />
}

function PillEntry(rawProps: PillEntryInternalProps): ReactNode {
	const { sessionId, host, fallbackT } = rawProps
	const t = typeof rawProps.t === 'function' ? rawProps.t : fallbackT
	if (typeof sessionId !== 'string' || sessionId.trim() === '') return null
	if (typeof rawProps.useSession === 'function' && typeof rawProps.useSessionStatus === 'function') {
		return (
			<ObservedPill
				sessionId={sessionId}
				t={t}
				host={host}
				useSession={rawProps.useSession}
				useSessionStatus={rawProps.useSessionStatus}
			/>
		)
	}
	return <PillRoot sessionId={sessionId} host={host} fallbackT={t} activityKey={undefined} />
}

function pillSeated(slots: PillSlotsLike): boolean {
	try {
		const entries = slots.entries?.(PILL_SLOT_NAME)
		if (!Array.isArray(entries)) return false
		return entries.some((entry) => {
			const options = (entry as { options?: { id?: unknown; key?: unknown } } | null)?.options
			return options?.id === PILL_ENTRY_ID || options?.key === PILL_ENTRY_ID
		})
	} catch {
		return false
	}
}

/**
 * Register the runtime status pill in `conversation.composer.dock`. Skips when
 * the entry id is already seated (HMR/re-apply guard) and never replaces other
 * entries. Failures are reported through `warn` and never break the settings
 * page or plugin apply.
 */
export function registerDockPill(
	slots: PillSlotsLike,
	host: HostServices,
	fallbackT: Translate,
	warn?: (message: string, error?: unknown) => void,
): void {
	if (pillSeated(slots)) return
	const PillComponent: ComponentType<DockPillProps> = (props) => (
		<PillEntry {...props} host={host} fallbackT={fallbackT} />
	)
	// Host slots own the disposer returned by inject/register and dispose it with
	// this plugin fiber (unload/HMR), like plugins.row.config.
	try {
		slots.inject(PILL_SLOT_NAME, () =>
			slots.register(
				{
					name: PILL_SLOT_NAME,
					id: PILL_ENTRY_ID,
					order: PILL_ENTRY_ORDER,
					locale: LOCALE_NAMESPACE,
				},
				PillComponent,
			),
		)
	} catch (error) {
		warn?.(`could not register ${PILL_SLOT_NAME}`, error)
	}
}
