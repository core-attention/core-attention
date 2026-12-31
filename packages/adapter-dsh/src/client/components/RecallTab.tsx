/**
 * Recall tab: history recall tuning and the Embedding hybrid semantic recall
 * section (templates, draft fields, connection test).
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { CheckCircleIcon, NumberField, Section, SwitchRow, TextField } from './controls.js'
import {
	EMBEDDING_TEMPLATES,
	EMBEDDING_TEMPLATE_ORDER,
	applyEmbeddingTemplate,
	fieldDomId,
} from '../settings-model.js'
import type { EmbeddingTemplateId, FieldErrors, SettingsDraft, SettingsMode } from '../settings-model.js'
import type { Translate } from '../i18n.js'
import type { EmbeddingTestState } from './types.js'

export interface RecallTabProps {
	t: Translate
	draft: SettingsDraft
	mode: SettingsMode
	disabled: boolean
	errors: FieldErrors
	hasApiKey: boolean
	embeddingTest: EmbeddingTestState
	onDraftChange: (
		updater: (draft: SettingsDraft) => SettingsDraft,
		options?: { windowReset?: boolean },
	) => void
	onTestEmbedding: () => void
}

function errorText(t: Translate, errors: FieldErrors, path: string): string | undefined {
	const key = errors[path]
	return key === undefined ? undefined : t(key)
}

export function RecallTab({
	t,
	draft,
	mode,
	disabled,
	errors,
	hasApiKey,
	embeddingTest,
	onDraftChange,
	onTestEmbedding,
}: RecallTabProps): ReactNode {
	const [templateMessage, setTemplateMessage] = useState<string | null>(null)
	const embedding = draft.recall.embedding

	useEffect(() => {
		if (embeddingTest.status !== 'idle') setTemplateMessage(null)
	}, [embeddingTest.status])

	const applyTemplate = (id: EmbeddingTemplateId): void => {
		const template = EMBEDDING_TEMPLATES[id]
		if (!template) return
		onDraftChange((current) => applyEmbeddingTemplate(current, id))
		setTemplateMessage(t('embedding.template.applied', { label: t(template.labelKey) }))
	}

	const draftKeyTyped = embedding.apiKey.trim() !== ''
	const keyStatusText = draftKeyTyped
		? t('embedding.apiKey.status.pending')
		: hasApiKey
			? t('embedding.apiKey.status.configured')
			: t('embedding.apiKey.status.notConfigured')
	const keyStatusClass = draftKeyTyped
		? 'ca-tag ca-tag-accent'
		: hasApiKey
			? 'ca-tag ca-tag-success'
			: 'ca-tag'

	const requestUrl = (() => {
		const base = embedding.baseURL.trim().replace(/\/+$/, '')
		return base === '' ? '/v1/embeddings' : `${base}/embeddings`
	})()

	let testResult: ReactNode
	let testResultClass = 'ca-inline-result ca-mt-8'
	if (embeddingTest.status === 'testing') {
		testResult = <span>{t('embedding.test.requesting', { url: requestUrl })}</span>
	} else if (embeddingTest.status === 'success') {
		testResultClass = 'ca-inline-result ca-mt-8 is-success'
		testResult = (
			<>
				<CheckCircleIcon />
				<span>
					{t('embedding.test.success', {
						latencyMs: Math.max(0, Math.round(embeddingTest.latencyMs)),
						dimension: embeddingTest.dimension,
						model: embeddingTest.model,
					})}
				</span>
			</>
		)
	} else if (embeddingTest.status === 'error') {
		testResultClass = 'ca-inline-result ca-mt-8 is-error'
		testResult = <span>{t('embedding.test.failure', { reason: embeddingTest.message })}</span>
	} else if (templateMessage !== null) {
		testResult = <span>{templateMessage}</span>
	} else {
		testResult = <span>{t('embedding.test.idle')}</span>
	}

	return (
		<>
			<Section id="ca-sec-recall" title={t('recall.title')} subtitle={t('recall.subtitle')}>
				<div className="ca-rows">
					<SwitchRow
						id="ca-recall-enabled"
						label={t('recall.enabled.label')}
						description={t('recall.enabled.desc')}
						checked={draft.recall.enabled}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({ ...current, recall: { ...current.recall, enabled: next } }))
						}}
					/>
				</div>
				{mode === 'advanced' ? (
					<div className="ca-field-grid cols-3">
						<NumberField
							id={fieldDomId('recall.topK')}
							label={t('recall.topK')}
							value={draft.recall.topK}
							min={1}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'recall.topK')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: { ...current.recall, topK: value ?? 1 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.injectTopK')}
							label={t('recall.injectTopK')}
							value={draft.recall.injectTopK}
							min={1}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'recall.injectTopK')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: { ...current.recall, injectTopK: value ?? 1 },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.maxBlockTokens')}
							label={t('recall.maxBlockTokens')}
							value={draft.recall.maxBlockTokens}
							min={1}
							step={256}
							unit={t('window.unitTokens')}
							disabled={disabled}
							error={errorText(t, errors, 'recall.maxBlockTokens')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: { ...current.recall, maxBlockTokens: value ?? 1 },
								}))
							}}
						/>
					</div>
				) : null}
			</Section>

			<Section
				id="ca-sec-embedding"
				title={t('embedding.title')}
				subtitle={t('embedding.subtitle')}
				extra={
					<div className="ca-template-row" aria-label={t('embedding.templates.label')}>
						<span className="ca-label">{t('embedding.templates.label')}</span>
						{EMBEDDING_TEMPLATE_ORDER.map((id) => (
							<button
								key={id}
								type="button"
								className="ca-chip"
								disabled={disabled}
								onClick={() => {
									applyTemplate(id)
								}}
							>
								{t(EMBEDDING_TEMPLATES[id].labelKey)}
							</button>
						))}
					</div>
				}
			>
				<div className="ca-rows">
					<SwitchRow
						id="ca-embedding-enabled"
						label={t('embedding.enabled.label')}
						description={t('embedding.enabled.desc')}
						checked={embedding.enabled}
						disabled={disabled}
						onChange={(next) => {
							onDraftChange((current) => ({
								...current,
								recall: {
									...current.recall,
									embedding: { ...current.recall.embedding, enabled: next },
								},
							}))
						}}
					/>
				</div>

				<div className="ca-field-grid">
					<TextField
						id={fieldDomId('recall.embedding.baseURL')}
						className="ca-field span-2"
						label={t('embedding.baseURL')}
						value={embedding.baseURL}
						type="url"
						placeholder={t('embedding.baseURL.placeholder')}
						error={errorText(t, errors, 'recall.embedding.baseURL')}
						disabled={disabled}
						onChange={(value) => {
							onDraftChange((current) => ({
								...current,
								recall: {
									...current.recall,
									embedding: { ...current.recall.embedding, baseURL: value },
								},
							}))
						}}
					/>
					<TextField
						id={fieldDomId('recall.embedding.model')}
						label={t('embedding.model')}
						value={embedding.model}
						placeholder={t('embedding.model.placeholder')}
						disabled={disabled}
						onChange={(value) => {
							onDraftChange((current) => ({
								...current,
								recall: {
									...current.recall,
									embedding: { ...current.recall.embedding, model: value },
								},
							}))
						}}
					/>
					<TextField
						id={fieldDomId('recall.embedding.apiKeyEnv')}
						label={t('embedding.apiKeyEnv')}
						value={embedding.apiKeyEnv}
						placeholder={t('embedding.apiKeyEnv.placeholder')}
						disabled={disabled}
						onChange={(value) => {
							onDraftChange((current) => ({
								...current,
								recall: {
									...current.recall,
									embedding: { ...current.recall.embedding, apiKeyEnv: value },
								},
							}))
						}}
					/>
					<TextField
						id={fieldDomId('recall.embedding.apiKey')}
						className="ca-field span-2"
						label={t('embedding.apiKey')}
						value={embedding.apiKey}
						type="password"
						placeholder={t('embedding.apiKey.placeholder')}
						hint={
							<>
								<span className={keyStatusClass}>{keyStatusText}</span> {t('embedding.apiKey.hint')}
							</>
						}
						disabled={disabled}
						onChange={(value) => {
							onDraftChange((current) => ({
								...current,
								recall: {
									...current.recall,
									embedding: { ...current.recall.embedding, apiKey: value },
								},
							}))
						}}
					/>
				</div>

				{mode === 'advanced' ? (
					<div className="ca-field-grid cols-3">
						<NumberField
							id={fieldDomId('recall.embedding.dimensions')}
							label={t('embedding.dimensions')}
							value={embedding.dimensions}
							min={0}
							step={1}
							hint={t('embedding.dimensions.hint')}
							disabled={disabled}
							error={errorText(t, errors, 'recall.embedding.dimensions')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: {
										...current.recall,
										embedding: { ...current.recall.embedding, dimensions: value ?? 0 },
									},
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.embedding.timeoutMs')}
							label={t('embedding.timeoutMs')}
							value={embedding.timeoutMs}
							min={100}
							step={500}
							unit="ms"
							disabled={disabled}
							error={errorText(t, errors, 'recall.embedding.timeoutMs')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: {
										...current.recall,
										embedding: { ...current.recall.embedding, timeoutMs: value ?? 100 },
									},
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.embedding.vectorWeight')}
							label={t('embedding.vectorWeight')}
							value={embedding.vectorWeight}
							min={0}
							max={1}
							step={0.05}
							inputMode="decimal"
							disabled={disabled}
							error={errorText(t, errors, 'recall.embedding.vectorWeight')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: {
										...current.recall,
										embedding: { ...current.recall.embedding, vectorWeight: value ?? 0 },
									},
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.embedding.rrfK')}
							label={t('embedding.rrfK')}
							value={embedding.rrfK}
							min={1}
							step={1}
							disabled={disabled}
							error={errorText(t, errors, 'recall.embedding.rrfK')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: {
										...current.recall,
										embedding: { ...current.recall.embedding, rrfK: value ?? 1 },
									},
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.salienceWeight')}
							label={t('embedding.salienceWeight')}
							value={draft.recall.salienceWeight}
							min={0}
							step={0.1}
							inputMode="decimal"
							nullable
							placeholder={t('embedding.optionalPlaceholder')}
							disabled={disabled}
							error={errorText(t, errors, 'recall.salienceWeight')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: { ...current.recall, salienceWeight: value },
								}))
							}}
						/>
						<NumberField
							id={fieldDomId('recall.halfLifeSeqs')}
							label={t('embedding.halfLifeSeqs')}
							value={draft.recall.halfLifeSeqs}
							min={1}
							step={1}
							nullable
							placeholder={t('embedding.optionalPlaceholder')}
							disabled={disabled}
							error={errorText(t, errors, 'recall.halfLifeSeqs')}
							onChange={(value) => {
								onDraftChange((current) => ({
									...current,
									recall: { ...current.recall, halfLifeSeqs: value },
								}))
							}}
						/>
					</div>
				) : null}

				<div className="ca-row ca-mt-12">
					<div className="ca-row-text">
						<span className="ca-row-label">{t('embedding.test.label')}</span>
						<span className="ca-row-desc">{t('embedding.test.desc')}</span>
					</div>
					<div className="ca-row-control">
						<button
							type="button"
							className="ca-btn ca-btn-secondary ca-btn-sm"
							disabled={embeddingTest.status === 'testing'}
							aria-busy={embeddingTest.status === 'testing'}
							onClick={onTestEmbedding}
						>
							{embeddingTest.status === 'testing' ? t('embedding.test.busy') : t('embedding.test.button')}
						</button>
					</div>
				</div>
				<div className={testResultClass} role="status" aria-live="polite">
					{testResult}
				</div>
			</Section>
		</>
	)
}
