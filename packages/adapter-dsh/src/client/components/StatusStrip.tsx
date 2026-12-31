/**
 * Read-only runtime overview strip above the settings tabs.
 */
import type { ReactNode } from 'react'
import { formatTokens, formatVersion } from '../format.js'
import { normalizeSettings, statusWindowCap } from '../settings-model.js'
import type { Translate } from '../i18n.js'
import type { StatusView } from './types.js'

export interface StatusStripProps {
	t: Translate
	status: StatusView
	readOnly: boolean
	onRetry: () => void
}

export function StatusStrip({ t, status, readOnly, onRetry }: StatusStripProps): ReactNode {
	if (status.status === 'loading') {
		return (
			<div className="ca-status-strip" aria-label={t('status.aria')} aria-busy="true">
				<div className="ca-status-main">
					<span className="ca-status-skeleton" aria-hidden="true" />
					<span>{t('status.loading')}</span>
				</div>
			</div>
		)
	}

	if (status.status === 'error') {
		return (
			<div className="ca-status-strip" role="status" aria-live="polite">
				<div className="ca-status-main">
					<span className="ca-status-dot is-muted" aria-hidden="true" />
					<span>{t('status.error')}</span>
				</div>
				<button type="button" className="ca-btn ca-btn-ghost ca-btn-sm" onClick={onRetry}>
					{t('status.retry')}
				</button>
			</div>
		)
	}

	const summary =
		status.data.effectiveSettings !== null && typeof status.data.effectiveSettings === 'object'
			? status.data.effectiveSettings
			: {}
	const cap = statusWindowCap(summary)
	const normalized = normalizeSettings(summary)
	const overridden = summary.windowOverridden === true
	const presetLabel = overridden ? t('status.customPreset') : normalized.draft.preset
	const warnings = Array.isArray(status.data.warnings) ? status.data.warnings : []

	return (
		<div className="ca-status-strip" aria-label={t('status.aria')}>
			<div className="ca-status-main">
				<span className="ca-status-dot" aria-hidden="true" />
				<span>{t('status.running')}</span>
				<span className="ca-status-sep" aria-hidden="true">
					·
				</span>
				<span>
					{t('status.cap')} <strong className="ca-tabular">{cap === null ? '—' : formatTokens(cap)}</strong>
				</span>
				<span className="ca-status-sep" aria-hidden="true">
					·
				</span>
				<span>
					{t('status.preset')} <strong>{presetLabel}</strong>
				</span>
				<span className="ca-status-sep" aria-hidden="true">
					·
				</span>
				<span>
					{t('status.version')} {formatVersion(status.data.version)}
				</span>
			</div>
			<span className={readOnly ? 'ca-status-tag is-readonly' : 'ca-status-tag'}>
				{readOnly ? t('status.readonly') : t('status.editable')}
			</span>
			{warnings.length > 0 ? (
				<div className="ca-status-warning">
					<span>{t('status.warningCount', { count: warnings.length })}</span>
					{warnings.map((warning, index) => (
						<span key={`${index}-${warning}`}>{warning}</span>
					))}
				</div>
			) : null}
		</div>
	)
}
