import { useId, useRef } from 'react';
import { Icon } from '../../Icon';
import {
  formatFileSize,
  getAttachmentIcon,
  MAX_ATTACHMENTS_PER_EVENT,
  redactTextForDiary,
} from '../../../lib/demands';
import {
  ACTION_MODES,
  applyRedactedSelection,
  QUICK_EVENT_PRESETS,
  type AdminActionMode,
} from './redactedText';
import type { DemandStatus, DemandSubmission } from '../../../types/domain';

interface AdminDemandsDispatchFormProps {
  selectedDemand: DemandSubmission;
  actionMode: AdminActionMode;
  requestResponse: boolean;
  dispatchTitle: string;
  dispatchMessage: string;
  nextStatus: DemandStatus;
  reqItemDraft: string;
  requestedItems: string[];
  dueDate: string;
  notifyEmail: boolean;
  dispatchFiles: File[];
  submitting: boolean;
  publishOnFinalize: boolean;
  finalPubDemandText: string;
  finalPubResText: string;
  redactingAi: boolean;
  onChangeActionMode: (mode: AdminActionMode) => void;
  onChangeRequestResponse: (v: boolean) => void;
  onChangeDispatchTitle: (v: string) => void;
  onChangeDispatchMessage: (v: string) => void;
  onChangeNextStatus: (v: DemandStatus) => void;
  onChangeReqItemDraft: (v: string) => void;
  onAddReqItem: () => void;
  onRemoveReqItem: (idx: number) => void;
  onChangeDueDate: (v: string) => void;
  onChangeNotifyEmail: (v: boolean) => void;
  onAddAdminFiles: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRemoveAdminFile: (idx: number) => void;
  onChangePublishOnFinalize: (v: boolean) => void;
  onChangeFinalPubDemandText: (v: string) => void;
  onChangeFinalPubResText: (v: string) => void;
  onOpenDiaryEditor: () => void;
  onAiRedactFinalize: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function AdminDemandsDispatchForm({
  selectedDemand,
  actionMode,
  requestResponse,
  dispatchTitle,
  dispatchMessage,
  nextStatus,
  reqItemDraft,
  requestedItems,
  dueDate,
  notifyEmail,
  dispatchFiles,
  submitting,
  publishOnFinalize,
  finalPubDemandText,
  finalPubResText,
  redactingAi,
  onChangeActionMode,
  onChangeRequestResponse,
  onChangeDispatchTitle,
  onChangeDispatchMessage,
  onChangeNextStatus,
  onChangeReqItemDraft,
  onAddReqItem,
  onRemoveReqItem,
  onChangeDueDate,
  onChangeNotifyEmail,
  onAddAdminFiles,
  onRemoveAdminFile,
  onChangePublishOnFinalize,
  onChangeFinalPubDemandText,
  onChangeFinalPubResText,
  onOpenDiaryEditor,
  onAiRedactFinalize,
  onSubmit,
  onNotify,
}: AdminDemandsDispatchFormProps) {
  const actionHeadingId = useId();
  const adminFileInputRef = useRef<HTMLInputElement>(null);
  const finalPubDemandRef = useRef<HTMLTextAreaElement>(null);
  const finalPubResRef = useRef<HTMLTextAreaElement>(null);

  const actionModeIdx = ACTION_MODES.findIndex((m) => m.id === actionMode);
  const canEmailRequester = Boolean(!selectedDemand.anonymous && selectedDemand.senderEmail);
  const canPublishToDiary = !selectedDemand.confidential && Boolean(selectedDemand.userAllowsPublic);

  return (
    <form
      onSubmit={onSubmit}
      className="m3-card"
      aria-labelledby={actionHeadingId}
      style={{ display: 'grid', gap: '1.1rem' }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem' }}>
        <div>
          <h2 id={actionHeadingId} style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="gavel" size={22} />
            <span>Despachar no Processo {selectedDemand.protocolNumber}</span>
          </h2>
          <p className="text-muted" style={{ margin: '0.2rem 0 0', fontSize: '0.86rem' }}>
            Registre novos eventos, finalize o protocolo ou gerencie a publicação no Diário Oficial.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
          {selectedDemand.userAllowsPublic && !selectedDemand.isPublic && !selectedDemand.confidential && (
            <span className="m3-badge m3-badge--gold" style={{ fontSize: '0.75rem' }}>
              <Icon name="visibility" size={14} />
              <span>Aluno autorizou Diário</span>
            </span>
          )}
          {!selectedDemand.confidential && (
            <button
              type="button"
              className={`m3-btn ${selectedDemand.isPublic ? 'm3-btn--tonal' : 'm3-btn--outlined'}`}
              style={{ minBlockSize: '36px', padding: '0.35rem 0.9rem', fontSize: '0.84rem' }}
              onClick={onOpenDiaryEditor}
            >
              <Icon name="newspaper" size={17} />
              <span>{selectedDemand.isPublic ? 'No Diário Oficial (Editar)' : 'Publicar no Diário'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Abas segmentadas deslizantes para ação administrativa */}
      <div
        className="m3-segmented-track"
        role="tablist"
        aria-label="Tipo de despacho"
        style={
          {
            '--seg-count': ACTION_MODES.length,
            '--seg-index': actionModeIdx,
            inlineSize: '100%',
          } as React.CSSProperties
        }
      >
        <span className="m3-segmented-pill" aria-hidden="true" />
        {ACTION_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={actionMode === m.id}
            className="m3-segmented-tab"
            onClick={() => {
              onChangeActionMode(m.id);
              if (m.id === 'finalize') {
                onChangeDispatchTitle('Demanda resolvida');
                onChangeDispatchMessage('');
              } else if (dispatchTitle === 'Demanda resolvida') {
                onChangeDispatchTitle('');
              }
            }}
          >
            <Icon name={m.icon} size={18} />
            <span>{m.label}</span>
          </button>
        ))}
      </div>

      {actionMode === 'event' && (
        <div style={{ display: 'grid', gap: '0.45rem' }}>
          <span className="m3-label-large" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
            Respostas padrão
          </span>
          <div className="admin-eproc-quick-chips" aria-label="Respostas padrão">
            {QUICK_EVENT_PRESETS.map((preset) => (
              <button
                key={preset.title}
                type="button"
                className="admin-eproc-quick-chip"
                onClick={() => {
                  onChangeDispatchTitle(preset.title);
                  onChangeDispatchMessage(preset.message);
                  onChangeNextStatus(preset.status);
                  onChangeRequestResponse(Boolean(preset.requestResponse));
                }}
              >
                {preset.title}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid-two">
        <div className="m3-field">
          <label htmlFor="admin-dispatch-title">Título do evento</label>
          <input
            id="admin-dispatch-title"
            type="text"
            className="m3-input"
            maxLength={140}
            placeholder={
              actionMode === 'finalize'
                ? 'Ex.: Parecer Final e Resolução da Demanda'
                : requestResponse
                  ? 'Ex.: Solicitação de documentos complementares'
                  : 'Ex.: Encaminhado à coordenação do curso'
            }
            value={dispatchTitle}
            onChange={(e) => onChangeDispatchTitle(e.target.value)}
          />
        </div>

        {actionMode === 'event' && (
          <div className="m3-field">
            <label htmlFor="admin-dispatch-status">Situação após envio</label>
            <select
              id="admin-dispatch-status"
              className="m3-select"
              value={nextStatus}
              onChange={(e) => {
                const val = e.target.value as DemandStatus;
                onChangeNextStatus(val);
                onChangeRequestResponse(val === 'aguardando_usuario');
              }}
            >
              <option value="em_analise">Em Tramitação / Análise</option>
              <option value="recebida">Protocolada (Triagem)</option>
              <option value="aguardando_usuario">Aguardando Solicitante (Doc / Resposta)</option>
            </select>
          </div>
        )}
      </div>

      {actionMode === 'event' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, fontSize: '0.9rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={requestResponse}
            onChange={(e) => {
              const checked = e.target.checked;
              onChangeRequestResponse(checked);
              onChangeNextStatus(checked ? 'aguardando_usuario' : 'em_analise');
            }}
          />
          <span>Solicitar documentos ou resposta do solicitante neste evento</span>
        </label>
      )}

      <div className="m3-field">
        <label htmlFor="admin-dispatch-msg">
          {actionMode === 'finalize'
            ? 'Parecer final / resposta conclusiva'
            : requestResponse
              ? 'Descrição do evento e orientações sobre o que o solicitante deve responder ou anexar'
              : 'Descrição do evento / atualização de andamento'}{' '}
          <span aria-hidden="true">*</span>
        </label>
        <textarea
          id="admin-dispatch-msg"
          className="m3-textarea"
          required
          minLength={3}
          maxLength={4000}
          placeholder={
            actionMode === 'finalize'
              ? 'Descreva a resolução alcançada. Após finalizar, o solicitante poderá avaliar ou pedir revisão...'
              : requestResponse
                ? 'Explique o andamento e quais informações ou documentos o solicitante precisa enviar...'
                : 'Registre o andamento atual para manter o solicitante informado na linha do tempo...'
          }
          value={dispatchMessage}
          onChange={(e) => onChangeDispatchMessage(e.target.value)}
        />
      </div>

      {actionMode === 'event' && requestResponse && (
        <div className="m3-card m3-card--tonal" style={{ padding: '0.9rem 1rem', display: 'grid', gap: '0.75rem' }}>
          <div className="grid-two">
            <div className="m3-field" style={{ gridColumn: '1 / -1' }}>
              <label htmlFor="admin-req-item" className="m3-label-large">
                Lista de documentos / itens solicitados (opcional)
              </label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  id="admin-req-item"
                  type="text"
                  className="m3-input"
                  style={{ flex: '1 1 14rem' }}
                  maxLength={180}
                  placeholder="Ex.: PDF da grade horária, print do e-mail ou data do ocorrido"
                  value={reqItemDraft}
                  onChange={(e) => onChangeReqItemDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      onAddReqItem();
                    }
                  }}
                />
                <button type="button" className="m3-btn m3-btn--outlined" onClick={onAddReqItem}>
                  <Icon name="add" size={18} />
                  <span>Adicionar item</span>
                </button>
              </div>
            </div>

            <div className="m3-field">
              <label htmlFor="admin-dispatch-due">Prazo sugerido (opcional)</label>
              <input
                id="admin-dispatch-due"
                type="date"
                className="m3-input"
                value={dueDate}
                onChange={(e) => onChangeDueDate(e.target.value)}
              />
            </div>
          </div>

          {requestedItems.length > 0 && (
            <div className="eproc-pending-files">
              {requestedItems.map((item, idx) => (
                <span key={`${item}-${idx}`} className="eproc-pending-file-chip">
                  <Icon name="check_box_outline_blank" size={15} />
                  <span>{item}</span>
                  <button
                    type="button"
                    className="eproc-chip-remove"
                    aria-label={`Remover item ${item}`}
                    onClick={() => onRemoveReqItem(idx)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Upload de anexos da diretoria */}
      <div className="eproc-upload-zone">
        <input
          ref={adminFileInputRef}
          type="file"
          accept="application/pdf,image/jpeg,image/png,image/webp"
          multiple
          className="visually-hidden"
          onChange={onAddAdminFiles}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.55rem' }}>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            disabled={dispatchFiles.length >= MAX_ATTACHMENTS_PER_EVENT}
            onClick={() => adminFileInputRef.current?.click()}
          >
            <Icon name="attach_file" size={18} />
            <span>
              Anexar Ofício / PDF / Imagem ({dispatchFiles.length}/{MAX_ATTACHMENTS_PER_EVENT})
            </span>
          </button>
          <span className="text-muted" style={{ fontSize: '0.8rem' }}>
            PDF, JPG, PNG ou WEBP até 10 MB
          </span>
        </div>

        {dispatchFiles.length > 0 && (
          <div className="eproc-pending-files">
            {dispatchFiles.map((file, idx) => (
              <span key={`${file.name}-${idx}`} className="eproc-pending-file-chip">
                <Icon name={getAttachmentIcon(file.type)} size={16} />
                <span>{file.name}</span>
                <small>({formatFileSize(file.size)})</small>
                <button
                  type="button"
                  className="eproc-chip-remove"
                  aria-label={`Remover ${file.name}`}
                  onClick={() => onRemoveAdminFile(idx)}
                >
                  <Icon name="close" size={14} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {actionMode === 'finalize' && !selectedDemand.confidential && (
        <div className="m3-card m3-card--tonal" style={{ padding: '0.95rem 1.05rem', display: 'grid', gap: '0.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.55rem',
                fontWeight: 650,
                cursor: canPublishToDiary ? 'pointer' : 'not-allowed',
                opacity: canPublishToDiary ? 1 : 0.65,
              }}
            >
              <input
                type="checkbox"
                checked={canPublishToDiary && publishOnFinalize}
                disabled={!canPublishToDiary}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangePublishOnFinalize(checked);
                  if (checked && !finalPubResText.trim() && dispatchMessage.trim()) {
                    onChangeFinalPubResText(
                      redactTextForDiary(dispatchMessage, [
                        selectedDemand.senderName,
                        selectedDemand.senderEmail,
                      ]),
                    );
                  }
                }}
              />
              <span>Publicar resolução no Diário Oficial (anonimizado)</span>
            </label>

            {selectedDemand.userAllowsPublic ? (
              <span className="m3-badge m3-badge--success" style={{ fontSize: '0.74rem' }}>
                Solicitante autorizou publicação anônima
              </span>
            ) : (
              <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                Solicitante manteve processo privado (não publicável no Diário)
              </span>
            )}
          </div>

          {canPublishToDiary && publishOnFinalize && (
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <div className="admin-eproc-quick-chips">
                <button
                  type="button"
                  className="admin-eproc-ai-chip"
                  disabled={redactingAi}
                  onClick={onAiRedactFinalize}
                >
                  <Icon name="auto_awesome" size={16} />
                  <span>{redactingAi ? 'Gerando publicação...' : 'Gerar publicação'}</span>
                </button>
                <button
                  type="button"
                  className="admin-eproc-quick-chip"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    applyRedactedSelection(
                      [
                        { ref: finalPubDemandRef, value: finalPubDemandText, setter: onChangeFinalPubDemandText },
                        { ref: finalPubResRef, value: finalPubResText, setter: onChangeFinalPubResText },
                      ],
                      onNotify,
                    )
                  }
                >
                  Aplicar [REDACTED] no texto selecionado
                </button>
              </div>

              <div className="m3-field">
                <label htmlFor="final-pub-demand">Texto público da demanda (anonimizado)</label>
                <textarea
                  ref={finalPubDemandRef}
                  id="final-pub-demand"
                  className="m3-textarea"
                  style={{ minBlockSize: '4.5rem' }}
                  value={finalPubDemandText}
                  onChange={(e) => onChangeFinalPubDemandText(e.target.value)}
                />
              </div>

              <div className="m3-field">
                <label htmlFor="final-pub-res">Resolução publicada no Diário (opcional — usa o parecer final se vazio)</label>
                <textarea
                  ref={finalPubResRef}
                  id="final-pub-res"
                  className="m3-textarea"
                  style={{ minBlockSize: '4.5rem' }}
                  placeholder="Deixe vazio para usar automaticamente o parecer final acima com [REDACTED], ou edite aqui..."
                  value={finalPubResText}
                  onChange={(e) => onChangeFinalPubResText(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>
      )}

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.55rem',
          fontSize: '0.88rem',
          opacity: canEmailRequester ? 1 : 0.65,
          cursor: canEmailRequester ? 'pointer' : 'not-allowed',
        }}
      >
        <input
          type="checkbox"
          checked={canEmailRequester && notifyEmail}
          disabled={!canEmailRequester}
          onChange={(e) => onChangeNotifyEmail(e.target.checked)}
        />
        <span>
          {canEmailRequester
            ? `Notificar solicitante por e-mail (${selectedDemand.senderEmail})`
            : 'Processo anônimo — acompanhamento feito apenas pelo portal com protocolo e chave'}
        </span>
      </label>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
        <button
          type="submit"
          className={`m3-btn btn-primary-25d ${
            actionMode === 'finalize'
              ? 'm3-btn--blue'
              : requestResponse
                ? 'm3-btn--gold'
                : 'm3-btn--filled'
          }`}
          disabled={submitting}
        >
          <Icon
            name={
              actionMode === 'finalize'
                ? 'task_alt'
                : requestResponse
                  ? 'assignment_late'
                  : 'send'
            }
            size={18}
          />
          <span>
            {submitting
              ? 'Registrando nos autos...'
              : actionMode === 'finalize'
                ? 'Finalizar Protocolo'
                : requestResponse
                  ? 'Registrar Evento e Solicitar Retorno'
                  : 'Registrar Novo Evento'}
          </span>
        </button>
      </div>
    </form>
  );
}
