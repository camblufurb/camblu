import { useRef } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { DEMAND_TOPICS, redactTextForDiary } from '../../../lib/demands';
import { applyRedactedSelection } from './redactedText';
import type { DemandStatus, DemandTopic } from '../../../types/domain';

interface AdminManualDemandDialogProps {
  open: boolean;
  onClose: () => void;
  canCreateMulher: boolean;
  manualTopic: DemandTopic;
  manualSubject: string;
  manualTurma: string;
  manualSenderName: string;
  manualSenderEmail: string;
  manualAnon: boolean;
  manualStatus: DemandStatus;
  manualMessage: string;
  manualResolution: string;
  manualIsPublic: boolean;
  manualPubDemand: string;
  manualPubRes: string;
  creatingManual: boolean;
  redactingAi: boolean;
  onChangeTopic: (v: DemandTopic) => void;
  onChangeSubject: (v: string) => void;
  onChangeTurma: (v: string) => void;
  onChangeSenderName: (v: string) => void;
  onChangeSenderEmail: (v: string) => void;
  onChangeAnon: (v: boolean) => void;
  onChangeStatus: (v: DemandStatus) => void;
  onChangeMessage: (v: string) => void;
  onChangeResolution: (v: string) => void;
  onChangeIsPublic: (v: boolean) => void;
  onChangePubDemand: (v: string) => void;
  onChangePubRes: (v: string) => void;
  onAiRedact: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function AdminManualDemandDialog({
  open,
  onClose,
  canCreateMulher,
  manualTopic,
  manualSubject,
  manualTurma,
  manualSenderName,
  manualSenderEmail,
  manualAnon,
  manualStatus,
  manualMessage,
  manualResolution,
  manualIsPublic,
  manualPubDemand,
  manualPubRes,
  creatingManual,
  redactingAi,
  onChangeTopic,
  onChangeSubject,
  onChangeTurma,
  onChangeSenderName,
  onChangeSenderEmail,
  onChangeAnon,
  onChangeStatus,
  onChangeMessage,
  onChangeResolution,
  onChangeIsPublic,
  onChangePubDemand,
  onChangePubRes,
  onAiRedact,
  onSubmit,
  onNotify,
}: AdminManualDemandDialogProps) {
  const manualPubDemandRef = useRef<HTMLTextAreaElement>(null);
  const manualPubResRef = useRef<HTMLTextAreaElement>(null);
  const isMulherTopic = manualTopic === 'CAMBLU Mulher';

  const allowedTopics = DEMAND_TOPICS.filter((t) => t.topic !== 'CAMBLU Mulher' || canCreateMulher);

  return (
    <M3Dialog open={open} onClose={onClose} title="Cadastrar Nova Demanda Manual" wide>
      <form onSubmit={onSubmit} style={{ display: 'grid', gap: '1rem' }}>
        <div className="grid-two">
          <div className="m3-field">
            <label htmlFor="manual-topic">Tópico</label>
            <select
              id="manual-topic"
              className="m3-select"
              value={manualTopic}
              onChange={(e) => {
                const nextTopic = e.target.value as DemandTopic;
                onChangeTopic(nextTopic);
                if (nextTopic === 'CAMBLU Mulher') {
                  onChangeIsPublic(false);
                }
              }}
            >
              {allowedTopics.map((t) => (
                <option key={t.topic} value={t.topic}>
                  {t.topic}
                </option>
              ))}
            </select>
          </div>

          <div className="m3-field">
            <label htmlFor="manual-status">Situação inicial</label>
            <select
              id="manual-status"
              className="m3-select"
              value={manualStatus}
              onChange={(e) => onChangeStatus(e.target.value as DemandStatus)}
            >
              <option value="recebida">Protocolada</option>
              <option value="em_analise">Em Tramitação</option>
              <option value="finalizada">Finalizada (já resolvida)</option>
            </select>
          </div>
        </div>

        <div className="grid-two">
          <div className="m3-field">
            <label htmlFor="manual-subject">Assunto / Título curto (opcional)</label>
            <input
              id="manual-subject"
              type="text"
              className="m3-input"
              maxLength={140}
              placeholder="Ex.: Demanda recebida presencialmente na reunião semanal"
              value={manualSubject}
              onChange={(e) => onChangeSubject(e.target.value)}
            />
          </div>
          <div className="m3-field">
            <label htmlFor="manual-turma">Turma (opcional)</label>
            <input
              id="manual-turma"
              type="text"
              inputMode="numeric"
              className="m3-input"
              maxLength={12}
              placeholder="Ex.: 63"
              value={manualTurma}
              onChange={(e) => onChangeTurma(e.target.value.replace(/\D+/g, ''))}
            />
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 600, cursor: 'pointer' }}>
          <input type="checkbox" checked={manualAnon} onChange={(e) => onChangeAnon(e.target.checked)} />
          <span>Registrar sem identificação nominal do solicitante (Anônimo)</span>
        </label>

        {!manualAnon && (
          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="manual-sender-name">Nome do solicitante (uso interno)</label>
              <input
                id="manual-sender-name"
                type="text"
                className="m3-input"
                maxLength={140}
                value={manualSenderName}
                onChange={(e) => onChangeSenderName(e.target.value)}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="manual-sender-email">E-mail do solicitante (uso interno)</label>
              <input
                id="manual-sender-email"
                type="email"
                className="m3-input"
                maxLength={160}
                value={manualSenderEmail}
                onChange={(e) => onChangeSenderEmail(e.target.value)}
              />
            </div>
          </div>
        )}

        <div className="m3-field">
          <label htmlFor="manual-message">
            Descrição da demanda <span aria-hidden="true">*</span>
          </label>
          <textarea
            id="manual-message"
            className="m3-textarea"
            required
            minLength={5}
            maxLength={4000}
            placeholder="Descreva a demanda apresentada..."
            value={manualMessage}
            onChange={(e) => onChangeMessage(e.target.value)}
          />
        </div>

        {manualStatus === 'finalizada' && (
          <div className="m3-field">
            <label htmlFor="manual-resolution">Resolução / parecer final</label>
            <textarea
              id="manual-resolution"
              className="m3-textarea"
              style={{ minBlockSize: '5rem' }}
              maxLength={4000}
              placeholder="Descreva a solução adotada..."
              value={manualResolution}
              onChange={(e) => onChangeResolution(e.target.value)}
            />
          </div>
        )}

        {!isMulherTopic && (
          <div className="m3-card m3-card--tonal" style={{ padding: '0.95rem 1.05rem', display: 'grid', gap: '0.7rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={manualIsPublic}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeIsPublic(checked);
                  if (checked) {
                    if (!manualPubDemand.trim() && manualMessage.trim()) {
                      onChangePubDemand(redactTextForDiary(manualMessage, [manualSenderName, manualSenderEmail]));
                    }
                    if (!manualPubRes.trim() && manualResolution.trim()) {
                      onChangePubRes(redactTextForDiary(manualResolution, [manualSenderName, manualSenderEmail]));
                    }
                  }
                }}
              />
              <span>Publicar no Diário Oficial (visível no front com anonimidade)</span>
            </label>

            {manualIsPublic && (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                <div className="admin-eproc-quick-chips">
                  <button
                    type="button"
                    className="admin-eproc-ai-chip"
                    disabled={redactingAi}
                    onClick={onAiRedact}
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
                          { ref: manualPubDemandRef, value: manualPubDemand, setter: onChangePubDemand },
                          { ref: manualPubResRef, value: manualPubRes, setter: onChangePubRes },
                        ],
                        onNotify,
                      )
                    }
                  >
                    Aplicar [REDACTED] no texto selecionado
                  </button>
                </div>

                <div className="m3-field">
                  <label htmlFor="manual-pub-demand">Texto público no Diário Oficial</label>
                  <textarea
                    ref={manualPubDemandRef}
                    id="manual-pub-demand"
                    className="m3-textarea"
                    style={{ minBlockSize: '4.5rem' }}
                    value={manualPubDemand}
                    onChange={(e) => onChangePubDemand(e.target.value)}
                  />
                </div>

                {manualStatus === 'finalizada' && (
                  <div className="m3-field">
                    <label htmlFor="manual-pub-res">Resolução pública no Diário Oficial</label>
                    <textarea
                      ref={manualPubResRef}
                      id="manual-pub-res"
                      className="m3-textarea"
                      style={{ minBlockSize: '4.5rem' }}
                      value={manualPubRes}
                      onChange={(e) => onChangePubRes(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
          <button type="button" className="m3-btn m3-btn--outlined" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={creatingManual}>
            <Icon name="save" size={18} />
            <span>{creatingManual ? 'Salvando...' : 'Cadastrar Demanda'}</span>
          </button>
        </div>
      </form>
    </M3Dialog>
  );
}
