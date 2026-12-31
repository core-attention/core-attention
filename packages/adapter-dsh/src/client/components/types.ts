/**
 * Shared prop and state types for the settings page and its tabs.
 */
import type { ConfigFormSnapshotLike, FallbackFormSource } from '../fallback-form.js'
import type { HostApi, StorageStats, StatusResponse, UpdateCheckResult } from '../host-api.js'
import type { Translate } from '../i18n.js'
import type { FieldErrors, SettingsDraft, SettingsMode, SettingsPathOp } from '../settings-model.js'

export type TabKey = 'basic' | 'recall' | 'audit'

export interface ConfigPageFormLike {
	state: ConfigFormSnapshotLike
	mutate: (ops: readonly SettingsPathOp[], expectedRevision?: number) => Promise<boolean>
}

export interface HostServices {
	fallback: FallbackFormSource
	api: HostApi
	openBundle: () => boolean
	/** Optional capability probe; when false the settings entry is hidden. */
	canOpenBundle?: () => boolean
	copyText: (text: string) => Promise<boolean>
}

export type StatusView =
	| { status: 'loading' }
	| { status: 'ready'; data: StatusResponse }
	| { status: 'error'; message: string }

export type StatsState =
	| { status: 'idle' }
	| { status: 'loading' }
	| { status: 'ready'; data: StorageStats }
	| { status: 'error'; message: string }

export type TailState =
	| { status: 'idle' }
	| { status: 'loading' }
	| { status: 'ready'; lines: string[] }
	| { status: 'error'; message: string }

export type EmbeddingTestState =
	| { status: 'idle' }
	| { status: 'testing' }
	| { status: 'success'; latencyMs: number; dimension: number; model: string }
	| { status: 'error'; message: string }

export type UpdateCheckState =
	| { status: 'idle' }
	| { status: 'checking' }
	| { status: 'success'; result: UpdateCheckResult }
	| { status: 'error'; message: string }

export interface TabCommonProps {
	t: Translate
	draft: SettingsDraft
	mode: SettingsMode
	disabled: boolean
	errors: FieldErrors
	onDraftChange: (
		updater: (draft: SettingsDraft) => SettingsDraft,
		options?: { windowReset?: boolean },
	) => void
}

