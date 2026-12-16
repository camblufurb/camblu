import { Fragment, useId, useRef, useState } from 'react';
import { Icon } from './Icon';
import { M3Dialog } from './M3Dialog';
import { useToast } from './ToastProvider';
import {
  canUserEvaluate,
  canUserRequestRevision,
  canUserRespond,
  DEMAND_EVENT_META,
  DEMAND_RATING_LABELS,
  DEMAND_STATUS_META,
  formatDemandDateOnly,
  formatDemandDateTime,
  formatFileSize,
  getAttachmentIcon,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_DEMAND_ATTACHMENT_BYTES,
  validateAttachmentFile,
} from '../lib/demands';
import {
  deleteDemandEventAdmin,
  evaluateDemandProcess,
  openDemandAttachment,
  reopenDemandForRevision,
  respondToDemand,
  updateDemandEventAdmin,
  updateDemandPublicConsent,
  type AnonymousCredentials,
} from '../lib/demandsService';
import { computeRetentionExpiryIso, exportDemandProcessPdf } from '../lib/demandPdfExporter';
import { getCanonicalSiteOrigin } from '../lib/validators';
import type { DemandAttachment, DemandEvent, DemandSubmission } from '../types/domain';

function renderWithRedactions(text: string) {
  const parts = String(text || '').split(/(\[REDACTED\])/g);
  return parts.map((part, idx) =>
    part === '[REDACTED]' ? (
      <span key={idx} className="eproc-redacted-tag" title="Informação ocultada para proteção de privacidade">
        [REDACTED]
      </span>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    ),
  );
}

interface DemandProcessDetailProps {
  demand: DemandSubmission;
  viewerRole: 'requester' | 'admin';
  anonymousCreds?: AnonymousCredentials;
  includeAuth: boolean;
  onDemandUpdated: (updated: DemandSubmission) => void;
  onClose?: () => void;
}

export function DemandProcessDetail({
  demand,
  viewerRole,
  anonymousCreds,
  includeAuth,
  onDemandUpdated,
  onClose,
}: DemandProcessDetailProps) {
  const { notify } = useToast();
  const replySectionRef = useRef<HTMLFormElement>(null);
  const replyFileInputRef = useRef<HTMLInputElement>(null);
  const replyFormHeadingId = useId();
  const evalHeadingId = useId();

  const openSolicitations = demand.events.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled);
  const [selectedSolicitationId, setSelectedSolicitationId] = useState<string>(openSolicitations[0]?.id || '');
  const [replyEntryKind, setReplyEntryKind] = useState<'informacao' | 'solicitacao'>('informacao');
  const [replyEventTitle, setReplyEventTitle] = useState('');
  const [replyMessage, setReplyMessage] = useState('');
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [submittingReply, setSubmittingReply] = useState(false);

  const [rating, setRating] = useState<number>(5);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [evalComment, setEvalComment] = useState('');
  const [submittingEval, setSubmittingEval] = useState(false);

  const [revisionOpen, setRevisionOpen] = useState(false);
  const [revisionComment, setRevisionComment] = useState('');
  const [submittingRevision, setSubmittingRevision] = useState(false);

  const [downloadingAttId, setDownloadingAttId] = useState<string | null>(null);
  const [updatingConsent, setUpdatingConsent] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Edição e exclusão de eventos no /back
  const [editingEvent, setEditingEvent] = useState<DemandEvent | null>(null);
  const [editEventTitle, setEditEventTitle] = useState('');
  const [editEventMessage, setEditEventMessage] = useState('');
  const [editEventDueDate, setEditEventDueDate] = useState('');
  const [editEventItemsText, setEditEventItemsText] = useState('');
  const [savingEventEdit, setSavingEventEdit] = useState(false);

  const [deletingEvent, setDeletingEvent] = useState<DemandEvent | null>(null);
  const [deletingEventPending, setDeletingEventPending] = useState(false);

  const openEditEventDialog = (ev: DemandEvent) => {
    setEditingEvent(ev);
    setEditEventTitle(ev.title);
    setEditEventMessage(ev.message);
    setEditEventDueDate(ev.dueDate || '');
    setEditEventItemsText((ev.requestedItems || []).join('\n'));
  };

  const handleSaveEventEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEvent) return;
    setSavingEventEdit(true);
    try {
      const requestedItems =
        editingEvent.type === 'solicitacao'
          ? editEventItemsText
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
          : undefined;
      const updated = await updateDemandEventAdmin({
        demand,
        eventId: editingEvent.id,
        title: editEventTitle,
        message: editEventMessage,
        dueDate: editingEvent.type === 'solicitacao' ? editEventDueDate.trim() || null : undefined,
        requestedItems,
      });
      onDemandUpdated(updated);
      setEditingEvent(null);
      notify('Evento atualizado com sucesso!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao atualizar o evento.', 'error');
    } finally {
      setSavingEventEdit(false);
    }
  };

  const handleConfirmDeleteEvent = async () => {
    if (!deletingEvent) return;
    setDeletingEventPending(true);
    try {
      const updated = await deleteDemandEventAdmin({
        demand,
        eventId: deletingEvent.id,
      });
      onDemandUpdated(updated);
      setDeletingEvent(null);
      notify('Evento excluído do processo.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao excluir o evento.', 'error');
    } finally {
      setDeletingEventPending(false);
    }
  };

  const statusMeta = DEMAND_STATUS_META[demand.status];
  const latestRevisionEvent = [...demand.events].reverse().find((ev) => ev.type === 'revisao');
  const latestFinalEvent = [...demand.events].reverse().find((ev) => ev.type === 'finalizacao');

  const handleCopyProtocol = async () => {
    try {
      await navigator.clipboard.writeText(demand.protocolNumber);
      notify(`Protocolo ${demand.protocolNumber} copiado!`);
    } catch {
      notify('Não foi possível copiar automaticamente. Selecione o código manualmente.', 'error');
    }
  };

  const adminAccessKey = viewerRole === 'admin' ? (demand.accessKey || demand.accessKeyDemo || null) : null;

  const handleCopyAccessKey = async () => {
    if (!adminAccessKey) return;
    try {
      await navigator.clipboard.writeText(adminAccessKey);
      notify(`Chave ${adminAccessKey} copiada!`);
    } catch {
      notify(`Chave de acesso: ${adminAccessKey}`, 'info');
    }
  };

  const shareProcessUrl = `${getCanonicalSiteOrigin()}/demandas?aba=acompanhar&protocolo=${encodeURIComponent(
    demand.protocolNumber,
  )}`;

  const handleShareProcessLink = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Processo ${demand.protocolNumber} — Ouvidoria CAMBLU`,
          url: shareProcessUrl,
        });
        return;
      } catch {
        // Fallback para cópia na área de transferência
      }
    }
    try {
      await navigator.clipboard.writeText(shareProcessUrl);
      notify(`Link do processo ${demand.protocolNumber} copiado!`);
    } catch {
      notify(`Link do processo: ${shareProcessUrl}`, 'info');
    }
  };

  const handleAddReplyFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    if (picked.length === 0) return;

    const next = [...replyFiles];
    for (const file of picked) {
      if (next.length >= MAX_ATTACHMENTS_PER_EVENT) {
        notify(`Máximo de ${MAX_ATTACHMENTS_PER_EVENT} anexos por resposta.`, 'info');
        break;
      }
      const check = validateAttachmentFile(file, MAX_DEMAND_ATTACHMENT_BYTES);
      if (!check.ok) {
        notify(check.error, 'error');
        continue;
      }
      next.push(file);
    }
    setReplyFiles(next);
  };

  const handleRemoveReplyFile = (idx: number) => {
    setReplyFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmitReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (replyMessage.trim().length < 2) {
      notify('Escreva sua resposta ou observação antes de enviar.', 'error');
      return;
    }

    setSubmittingReply(true);
    try {
      const targetSol =
        selectedSolicitationId && openSolicitations.some((s) => s.id === selectedSolicitationId)
          ? selectedSolicitationId
          : openSolicitations[0]?.id;

      const updated = await respondToDemand({
        demand,
        message: replyMessage,
        inReplyToEventId: replyEntryKind === 'informacao' ? targetSol : undefined,
        entryKind: replyEntryKind,
        eventTitle: replyEventTitle.trim() || undefined,
        files: replyFiles,
        creds: anonymousCreds,
        includeAuth,
      });
      onDemandUpdated(updated);
      setReplyMessage('');
      setReplyEventTitle('');
      setReplyEntryKind('informacao');
      setReplyFiles([]);
      notify('Manifestação registrada nos autos do processo!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enviar resposta.', 'error');
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleSubmitEvaluation = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingEval(true);
    try {
      const updated = await evaluateDemandProcess({
        demand,
        rating,
        comment: evalComment,
        creds: anonymousCreds,
        includeAuth,
      });
      onDemandUpdated(updated);
      setEvalComment('');
      notify('Avaliação registrada! Obrigado pelo seu feedback.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao registrar avaliação.', 'error');
    } finally {
      setSubmittingEval(false);
    }
  };

  const handleSubmitRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (revisionComment.trim().length < 10) {
      notify('Explique o motivo da revisão com pelo menos 10 caracteres.', 'error');
      return;
    }

    setSubmittingRevision(true);
    try {
      const updated = await reopenDemandForRevision({
        demand,
        comment: revisionComment,
        creds: anonymousCreds,
        includeAuth,
      });
      onDemandUpdated(updated);
      setRevisionComment('');
      setRevisionOpen(false);
      notify('Solicitação de revisão registrada! A demanda foi reaberta e encaminhada à diretoria.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao solicitar revisão.', 'error');
    } finally {
      setSubmittingRevision(false);
    }
  };

  const handleOpenAttachment = async (att: DemandAttachment) => {
    setDownloadingAttId(att.id);
    try {
      await openDemandAttachment({
        demandId: demand.id,
        attachment: att,
        creds: anonymousCreds,
        includeAuth,
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível abrir o documento.', 'error');
    } finally {
      setDownloadingAttId(null);
    }
  };

  const handleTogglePublicConsent = async (nextAllowed: boolean) => {
    setUpdatingConsent(true);
    try {
      const updated = await updateDemandPublicConsent({
        demand,
        userAllowsPublic: nextAllowed,
        creds: anonymousCreds,
        includeAuth,
      });
      onDemandUpdated(updated);
      notify(
        nextAllowed
          ? 'Autorização de publicação anônima no Diário Oficial registrada.'
          : 'Autorização de publicação no Diário Oficial removida.',
        'info',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível atualizar a preferência.', 'error');
    } finally {
      setUpdatingConsent(false);
    }
  };

  const handleExportProcessPdf = async () => {
    setExportingPdf(true);
    try {
      const { blob, fileName, attachedCount, failedAttachments } = await exportDemandProcessPdf({
        demand,
        creds: anonymousCreds,
        includeAuth,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);

      if (failedAttachments.length > 0) {
        notify(
          `PDF gerado, mas não foi possível incorporar: ${failedAttachments.join(', ')}.`,
          'info',
        );
      } else {
        notify(
          attachedCount > 0
            ? `PDF gerado com ${attachedCount} anexo(s) incorporado(s)!`
            : 'PDF completo do processo gerado!',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Não foi possível gerar o PDF do processo.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const retentionExpiryIso = computeRetentionExpiryIso(demand.closedAt || latestFinalEvent?.createdAt || null);
  const displayRating = hoverRating ?? rating;

  return (
    <article className="eproc-dossier m3-reveal" aria-label={`Processo ${demand.protocolNumber}`}>
      {/* Cabeçalho dos Autos */}
      <header className="m3-card eproc-dossier-header">
        <div className="eproc-dossier-toprow">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
            <span className="eproc-protocol-chip">
              <Icon name="gavel" size={16} />
              <code>{demand.protocolNumber}</code>
            </span>
            <button
              type="button"
              className="m3-btn m3-btn--text"
              style={{ minBlockSize: '34px', padding: '0.25rem 0.65rem', fontSize: '0.82rem' }}
              onClick={handleCopyProtocol}
              title="Copiar número do protocolo"
            >
              <Icon name="content_copy" size={15} />
              <span>Copiar</span>
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              style={{ minBlockSize: '34px', padding: '0.25rem 0.7rem', fontSize: '0.82rem' }}
              onClick={() => void handleShareProcessLink()}
              title="Compartilhar link direto do processo com protocolo embutido"
            >
              <Icon name="share" size={15} />
              <span>Compartilhar link</span>
            </button>
            <span className={`m3-badge m3-badge--${statusMeta.badgeTone}`}>
              <Icon name={statusMeta.icon} size={15} />
              <span>{statusMeta.label}</span>
            </span>
            <span className={`m3-badge ${demand.confidential ? 'eproc-badge--mulher' : 'm3-badge--blue'}`}>
              <Icon name={demand.confidential ? 'shield_with_heart' : 'label'} size={15} />
              <span>{demand.topic}</span>
            </span>
            {demand.isPublic && (
              <span className="m3-badge m3-badge--success">
                <Icon name="newspaper" size={14} />
                <span>Publicado no Diário Oficial</span>
              </span>
            )}
            {viewerRole === 'admin' && (
              adminAccessKey ? (
                <button
                  type="button"
                  className="m3-btn m3-btn--tonal"
                  style={{ minBlockSize: '34px', padding: '0.25rem 0.7rem', fontSize: '0.82rem' }}
                  onClick={handleCopyAccessKey}
                  title="Copiar chave de acesso do processo"
                >
                  <Icon name="key" size={15} />
                  <span>Chave: <code>{adminAccessKey}</code></span>
                </button>
              ) : (
                <span className="m3-badge m3-badge--neutral" title="Processos vinculados à Conta Google usam login; protocolos anônimos antigos armazenavam apenas hash.">
                  <Icon name="key_off" size={14} />
                  <span>
                    {demand.trackingMode === 'account'
                      ? 'Sem chave (Conta Google)'
                      : 'Chave indisponível (protocolo anterior)'}
                  </span>
                </span>
              )
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
            <button
              type="button"
              className="m3-btn m3-btn--tonal"
              style={{ minBlockSize: '36px', padding: '0.35rem 0.85rem', fontSize: '0.84rem' }}
              disabled={exportingPdf}
              onClick={handleExportProcessPdf}
            >
              <Icon name="picture_as_pdf" size={17} />
              <span>{exportingPdf ? 'Gerando PDF...' : 'Baixar Processo (.pdf)'}</span>
            </button>
            {onClose && (
              <button type="button" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '36px' }} onClick={onClose}>
                <Icon name="arrow_back" size={17} />
                <span>Voltar à lista</span>
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <h2 style={{ margin: 0 }}>
            {demand.subject || `${demand.topic} · ${demand.protocolNumber}`}
          </h2>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.92rem' }}>
            {statusMeta.description}
          </p>
        </div>

        {demand.confidential && (
          <div className="eproc-confidential-strip" role="note">
            <Icon name="lock" size={18} />
            <span>
              <strong>Sigilo CAMBLU Mulher:</strong> este protocolo é acessado exclusivamente por duas integrantes
              mulheres da atual gestão do CAMBLU.
            </span>
          </div>
        )}

        {demand.mergedProtocols && demand.mergedProtocols.length > 0 && (
          <div className="m3-card m3-card--tonal" style={{ padding: '0.75rem 0.95rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }} role="note">
            <Icon name="merge" size={18} className="m3-badge--blue" />
            <span style={{ fontSize: '0.86rem' }}>
              <strong>Processo unificado:</strong> reúne as demandas{' '}
              {demand.mergedProtocols.map((p) => (
                <code key={p} style={{ marginInline: '0.18rem' }}>{p}</code>
              ))}{' '}
              com acesso compartilhado entre todos os solicitantes.
            </span>
          </div>
        )}

        <dl className="eproc-meta-grid">
          <div>
            <dt>Modalidade</dt>
            <dd>
              <Icon name={demand.anonymous ? 'visibility_off' : 'verified_user'} size={15} />
              <span>{demand.anonymous ? 'Anônimo (Protocolo + Chave)' : 'Conta Google vinculada'}</span>
            </dd>
          </div>
          <div>
            <dt>Solicitante</dt>
            <dd>
              {demand.anonymous
                ? 'Identidade protegida (Anônimo)'
                : [demand.senderName, demand.senderEmail].filter(Boolean).join(' · ') || 'Identificado'}
            </dd>
          </div>
          {demand.turma && (
            <div>
              <dt>Turma</dt>
              <dd>Turma {demand.turma}</dd>
            </div>
          )}
          <div>
            <dt>Autuação</dt>
            <dd>{formatDemandDateTime(demand.createdAt)}</dd>
          </div>
          <div>
            <dt>Última movimentação</dt>
            <dd>{formatDemandDateTime(demand.updatedAt)}</dd>
          </div>
          <div>
            <dt>Movimentações</dt>
            <dd>
              {demand.events.length} {demand.events.length === 1 ? 'evento' : 'eventos'}
              {demand.revisionCount > 0
                ? ` · ${demand.revisionCount} ${demand.revisionCount === 1 ? 'revisão' : 'revisões'}`
                : ''}
            </dd>
          </div>
          <div>
            <dt>Diário Oficial</dt>
            <dd>
              {demand.isPublic
                ? 'Publicado (anonimizado)'
                : demand.userAllowsPublic
                  ? 'Autorizado pelo solicitante'
                  : 'Privado'}
            </dd>
          </div>
        </dl>

        {viewerRole === 'requester' && (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.55rem',
              fontSize: '0.86rem',
              paddingBlockStart: '0.55rem',
              borderBlockStart: '1px solid var(--md-sys-color-outline-variant)',
              cursor: updatingConsent ? 'wait' : 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(demand.userAllowsPublic)}
              disabled={updatingConsent}
              onChange={(e) => handleTogglePublicConsent(e.target.checked)}
            />
            <span>
              Permitir que a gestão publique este processo no <strong>Diário Oficial</strong> com anonimidade (nome e
              dados ocultados com <code>[REDACTED]</code>).
            </span>
          </label>
        )}
      </header>

      {/* Encerramento: Avaliação + Pedido de Revisão (Solicitante — no topo acima da linha do tempo) */}
      {viewerRole === 'requester' && demand.status === 'finalizada' && (
        <section className="m3-card eproc-finalized-card" aria-labelledby={evalHeadingId}>
          <div style={{ display: 'grid', gap: '0.35rem' }}>
            <span className="m3-badge m3-badge--success" style={{ inlineSize: 'fit-content' }}>
              <Icon name="task_alt" size={15} />
              <span>Protocolo Finalizado</span>
            </span>
            <h3 id={evalHeadingId} style={{ margin: 0 }}>
              O que achou da resolução do seu processo?
            </h3>
            {latestFinalEvent && (
              <p className="text-muted" style={{ margin: 0, fontSize: '0.9rem' }}>
                Parecer final registrado em {formatDemandDateTime(latestFinalEvent.createdAt)}. Você pode avaliar o
                atendimento abaixo ou solicitar uma revisão caso algo ainda precise de atenção.
              </p>
            )}

            <div className="m3-card m3-card--gold" style={{ padding: '0.9rem 1.05rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }} role="note">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', flex: '1 1 18rem' }}>
                <Icon name="delete_sweep" size={22} />
                <div style={{ display: 'grid', gap: '0.2rem' }}>
                  <strong>Aviso de retenção: documentos serão apagados em 30 dias</strong>
                  <p style={{ margin: 0, fontSize: '0.86rem' }}>
                    Os documentos e anexos deste processo serão excluídos automaticamente após 30 dias da conclusão
                    {retentionExpiryIso ? ` (previsão: ${formatDemandDateOnly(retentionExpiryIso)})` : ''}. Caso
                    precise guardar os registros e arquivos, faça o download completo agora.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="m3-btn m3-btn--filled btn-primary-25d"
                style={{ minBlockSize: '38px' }}
                disabled={exportingPdf}
                onClick={handleExportProcessPdf}
              >
                <Icon name="picture_as_pdf" size={18} />
                <span>{exportingPdf ? 'Gerando PDF...' : 'Baixar Processo (.pdf)'}</span>
              </button>
            </div>
          </div>

          {demand.evaluation ? (
            <div className="eproc-eval-summary">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span className="eproc-stars-readonly" aria-label={`Nota ${demand.evaluation.rating} de 5`}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Icon
                      key={star}
                      name="star"
                      filled={star <= demand.evaluation!.rating}
                      size={22}
                      className={star <= demand.evaluation!.rating ? 'eproc-star--active' : 'eproc-star--muted'}
                    />
                  ))}
                </span>
                <strong>
                  {demand.evaluation.rating}/5 · {DEMAND_RATING_LABELS[demand.evaluation.rating]}
                </strong>
              </div>
              {demand.evaluation.comment && (
                <p style={{ margin: 0, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  “{demand.evaluation.comment}”
                </p>
              )}
              <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                Avaliação enviada em {formatDemandDateTime(demand.evaluation.submittedAt)}. Obrigado por ajudar o CAMBLU
                a evoluir!
              </span>
            </div>
          ) : (
            canUserEvaluate(demand) && (
              <form onSubmit={handleSubmitEvaluation} className="eproc-eval-form">
                <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.45rem' }}>
                  <legend className="m3-label-large">Avalie o atendimento da diretoria</legend>
                  <div className="eproc-star-picker" role="radiogroup" aria-label="Nota de 1 a 5 estrelas">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const active = star <= displayRating;
                      return (
                        <button
                          key={star}
                          type="button"
                          role="radio"
                          aria-checked={rating === star}
                          aria-label={`${star} ${star === 1 ? 'estrela' : 'estrelas'} — ${DEMAND_RATING_LABELS[star]}`}
                          className={`eproc-star-btn ${active ? 'is-active' : ''}`}
                          onMouseEnter={() => setHoverRating(star)}
                          onMouseLeave={() => setHoverRating(null)}
                          onClick={() => setRating(star)}
                        >
                          <Icon name="star" filled={active} size={30} />
                        </button>
                      );
                    })}
                    <span className="eproc-star-caption">
                      <strong>{displayRating}/5</strong> · {DEMAND_RATING_LABELS[displayRating]}
                    </span>
                  </div>
                </fieldset>

                <div className="m3-field">
                  <label htmlFor="eproc-eval-comment">Comentário / feedback (opcional)</label>
                  <textarea
                    id="eproc-eval-comment"
                    className="m3-textarea"
                    style={{ minBlockSize: '5.5rem' }}
                    maxLength={1500}
                    placeholder="Conte o que funcionou bem ou como podemos melhorar o atendimento..."
                    value={evalComment}
                    onChange={(e) => setEvalComment(e.target.value)}
                  />
                </div>

                <div>
                  <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={submittingEval}>
                    <Icon name="thumb_up" size={18} />
                    <span>{submittingEval ? 'Enviando avaliação...' : 'Enviar Avaliação'}</span>
                  </button>
                </div>
              </form>
            )
          )}

          {canUserRequestRevision(demand) && (
            <div className="eproc-revision-box">
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                <div>
                  <strong>Não ficou resolvido ou precisa de complemento?</strong>
                  <p className="text-muted" style={{ margin: '0.15rem 0 0', fontSize: '0.86rem' }}>
                    Você pode solicitar revisão para reabrir este protocolo com um comentário para a diretoria.
                  </p>
                </div>
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  aria-expanded={revisionOpen}
                  onClick={() => setRevisionOpen((prev) => !prev)}
                >
                  <Icon name={revisionOpen ? 'expand_less' : 'replay'} size={18} />
                  <span>{revisionOpen ? 'Cancelar revisão' : 'Solicitar Revisão / Reabrir'}</span>
                </button>
              </div>

              {revisionOpen && (
                <form onSubmit={handleSubmitRevision} className="m3-reveal" style={{ display: 'grid', gap: '0.75rem', marginBlockStart: '0.85rem' }}>
                  <div className="m3-field">
                    <label htmlFor="eproc-revision-comment">
                      Justificativa do pedido de revisão <span aria-hidden="true">*</span>
                    </label>
                    <textarea
                      id="eproc-revision-comment"
                      className="m3-textarea"
                      required
                      minLength={10}
                      maxLength={2500}
                      placeholder="Explique detalhadamente o que ainda precisa ser reavaliado ou complementado pela diretoria..."
                      value={revisionComment}
                      onChange={(e) => setRevisionComment(e.target.value)}
                    />
                  </div>
                  <div>
                    <button
                      type="submit"
                      className="m3-btn m3-btn--gold btn-primary-25d"
                      disabled={submittingRevision}
                    >
                      <Icon name="history_edu" size={18} />
                      <span>{submittingRevision ? 'Reabrindo protocolo...' : 'Confirmar Pedido de Revisão'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </section>
      )}

      {/* Banner de Ação Pendente para o Solicitante */}
      {viewerRole === 'requester' && demand.status === 'aguardando_usuario' && (
        <div className="m3-card m3-card--gold eproc-callout" role="status">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
            <Icon name="pending_actions" size={24} />
            <div style={{ display: 'grid', gap: '0.35rem', flex: 1 }}>
              <strong>Ação necessária: a diretoria aguarda sua resposta ou documento</strong>
              <p style={{ margin: 0, fontSize: '0.92rem' }}>
                {openSolicitations.length > 0
                  ? `Há ${openSolicitations.length} ${openSolicitations.length === 1 ? 'solicitação pendente' : 'solicitações pendentes'} nos autos. Envie sua manifestação abaixo para que o processo continue tramitando.`
                  : 'A diretoria solicitou um retorno neste processo. Use o formulário abaixo para responder.'}
              </p>
            </div>
            <button
              type="button"
              className="m3-btn m3-btn--filled btn-primary-25d"
              style={{ minBlockSize: '38px' }}
              onClick={() => replySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
            >
              <Icon name="reply" size={17} />
              <span>Responder agora</span>
            </button>
          </div>
        </div>
      )}

      {/* Banner de Revisão no /back */}
      {viewerRole === 'admin' && demand.status === 'em_revisao' && latestRevisionEvent && (
        <div className="eproc-revision-banner" role="alert">
          <Icon name="history_edu" size={22} />
          <div style={{ display: 'grid', gap: '0.25rem' }}>
            <strong>Processo reaberto para revisão ({latestRevisionEvent.title})</strong>
            <p style={{ margin: 0 }}>{latestRevisionEvent.message}</p>
          </div>
        </div>
      )}

      {/* Linha do Tempo de Movimentações da Ouvidoria */}
      <section className="m3-card" aria-label="Linha do tempo de movimentações" style={{ display: 'grid', gap: '1.15rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="timeline" size={21} />
            <span>Eventos do Processo (Movimentações)</span>
          </h3>
          <span className="text-muted" style={{ fontSize: '0.84rem' }}>
            Ordem cronológica · {demand.events.length} {demand.events.length === 1 ? 'registro' : 'registros'}
          </span>
        </div>

        <ol className="eproc-timeline">
          {demand.events.map((ev) => {
            const evMeta = DEMAND_EVENT_META[ev.type] || DEMAND_EVENT_META.atualizacao;
            const isBoard = ev.authorRole === 'diretoria';
            return (
              <li
                key={ev.id}
                className={`eproc-timeline-item ${isBoard ? 'is-board' : 'is-requester'} is-type-${ev.type}`}
              >
                <div className={`eproc-timeline-node eproc-node--${evMeta.tone}`} aria-hidden="true">
                  <Icon name={evMeta.icon} size={18} />
                </div>

                <div className="eproc-timeline-card">
                  <div className="eproc-timeline-head">
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
                      <span className="eproc-seq-pill">#{ev.sequence}</span>
                      <strong className="eproc-event-title">
                        {viewerRole === 'admin' ? ev.title : renderWithRedactions(ev.title)}
                      </strong>
                      <span className={`m3-badge m3-badge--${evMeta.tone}`} style={{ fontSize: '0.74rem' }}>
                        {evMeta.label}
                      </span>
                      {ev.type === 'solicitacao' && (
                        <span
                          className={`m3-badge ${ev.requestFulfilled ? 'm3-badge--success' : 'm3-badge--gold'}`}
                          style={{ fontSize: '0.74rem' }}
                        >
                          <Icon name={ev.requestFulfilled ? 'check_circle' : 'schedule'} size={13} />
                          <span>{ev.requestFulfilled ? 'Atendida' : 'Pendente'}</span>
                        </span>
                      )}
                    </div>
                    <time className="text-muted" dateTime={ev.createdAt} style={{ fontSize: '0.8rem' }}>
                      {formatDemandDateTime(ev.createdAt)}
                    </time>
                  </div>

                  <div className="eproc-event-author">
                    <Icon name={isBoard ? 'verified_user' : 'person'} size={15} />
                    <span>
                      {viewerRole !== 'admin' && ev.authorRole === 'solicitante' ? (
                        <span className="eproc-redacted-tag" title="Autoria ocultada para preservação de privacidade">
                          [REDACTED]
                        </span>
                      ) : viewerRole === 'admin' ? (
                        ev.authorLabel
                      ) : (
                        renderWithRedactions(ev.authorLabel)
                      )}
                    </span>
                    {ev.notifiedByEmail && (
                      <span className="eproc-email-pill">
                        <Icon name="mark_email_read" size={13} />
                        <span>Notificado por e-mail</span>
                      </span>
                    )}
                  </div>

                  <p className="eproc-event-body">
                    {viewerRole === 'admin' ? ev.message : renderWithRedactions(ev.message)}
                  </p>

                  {ev.requestedItems && ev.requestedItems.length > 0 && (
                    <div className="eproc-requested-box">
                      <span className="m3-label-small" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                        <Icon name="checklist" size={15} />
                        <span>Documentos / informações solicitadas:</span>
                      </span>
                      <ul>
                        {ev.requestedItems.map((item, idx) => (
                          <li key={`${ev.id}-req-${idx}`}>{item}</li>
                        ))}
                      </ul>
                      {ev.dueDate && (
                        <span className="eproc-due-date">
                          <Icon name="event" size={14} />
                          <span>Prazo sugerido: {formatDemandDateOnly(ev.dueDate)}</span>
                        </span>
                      )}
                    </div>
                  )}

                  {ev.attachments && ev.attachments.length > 0 && (
                    <div className="eproc-attachments-list" aria-label="Anexos desta movimentação">
                      {ev.attachments.map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          className="eproc-attachment-chip"
                          disabled={downloadingAttId === att.id}
                          onClick={() => handleOpenAttachment(att)}
                        >
                          <Icon name={getAttachmentIcon(att.contentType)} size={18} />
                          <span className="eproc-attachment-name">{att.fileName}</span>
                          <span className="eproc-attachment-size">
                            {downloadingAttId === att.id ? 'Abrindo...' : formatFileSize(att.sizeBytes)}
                          </span>
                          <Icon name="download" size={16} />
                        </button>
                      ))}
                    </div>
                  )}

                  {viewerRole === 'admin' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', justifyContent: 'flex-end', paddingTop: '0.25rem' }}>
                      <button
                        type="button"
                        className="m3-btn m3-btn--text"
                        style={{ minBlockSize: '32px', padding: '0.2rem 0.6rem', fontSize: '0.8rem' }}
                        onClick={() => openEditEventDialog(ev)}
                      >
                        <Icon name="edit" size={15} />
                        <span>Editar</span>
                      </button>
                      {ev.type !== 'abertura' && demand.events.length > 1 && (
                        <button
                          type="button"
                          className="m3-btn m3-btn--text"
                          style={{
                            minBlockSize: '32px',
                            padding: '0.2rem 0.6rem',
                            fontSize: '0.8rem',
                            color: 'var(--md-sys-color-error)',
                          }}
                          onClick={() => setDeletingEvent(ev)}
                        >
                          <Icon name="delete" size={15} />
                          <span>Excluir</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Interação do Solicitante: Responder / Juntar Documentos */}
      {viewerRole === 'requester' && canUserRespond(demand) && (
        <form
          ref={replySectionRef}
          onSubmit={handleSubmitReply}
          className="m3-card eproc-reply-card"
          aria-labelledby={replyFormHeadingId}
        >
          <div style={{ display: 'grid', gap: '0.25rem' }}>
            <h3 id={replyFormHeadingId} style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <Icon name="upload_file" size={21} />
              <span>
                {openSolicitations.length > 0
                  ? 'Responder Solicitação & Anexar Documentos'
                  : 'Enviar Manifestação / Juntar Documentos'}
              </span>
            </h3>
            <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
              Sua resposta e eventuais arquivos entram imediatamente na linha do tempo do processo e notificam a diretoria.
            </p>
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="eproc-reply-kind">Tipo do novo evento</label>
              <select
                id="eproc-reply-kind"
                className="m3-select"
                value={replyEntryKind}
                onChange={(e) => setReplyEntryKind(e.target.value as 'informacao' | 'solicitacao')}
              >
                <option value="informacao">Informação / Esclarecimento</option>
                <option value="solicitacao">Nova Solicitação / Pedido</option>
              </select>
            </div>
            <div className="m3-field">
              <label htmlFor="eproc-reply-title">Assunto do evento (opcional)</label>
              <input
                id="eproc-reply-title"
                type="text"
                className="m3-input"
                maxLength={120}
                placeholder={
                  replyEntryKind === 'solicitacao'
                    ? 'Ex.: Pedido de inclusão de turma ou prazo'
                    : 'Ex.: Informações complementares'
                }
                value={replyEventTitle}
                onChange={(e) => setReplyEventTitle(e.target.value)}
              />
            </div>
          </div>

          {replyEntryKind === 'informacao' && openSolicitations.length > 1 && (
            <div className="m3-field">
              <label htmlFor="eproc-reply-sol">Respondendo à solicitação</label>
              <select
                id="eproc-reply-sol"
                className="m3-select"
                value={selectedSolicitationId}
                onChange={(e) => setSelectedSolicitationId(e.target.value)}
              >
                {openSolicitations.map((sol) => (
                  <option key={sol.id} value={sol.id}>
                    Evento #{sol.sequence} — {sol.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="m3-field">
            <label htmlFor="eproc-reply-msg">Sua resposta / esclarecimento</label>
            <textarea
              id="eproc-reply-msg"
              className="m3-textarea"
              required
              minLength={2}
              maxLength={4000}
              placeholder={
                replyEntryKind === 'solicitacao'
                  ? 'Descreva claramente sua nova solicitação ou encaminhamento desejado neste processo...'
                  : 'Escreva sua resposta à diretoria ou descreva os documentos que está anexando...'
              }
              value={replyMessage}
              onChange={(e) => setReplyMessage(e.target.value)}
            />
          </div>

          <div className="eproc-upload-zone">
            <input
              ref={replyFileInputRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              multiple
              className="visually-hidden"
              onChange={handleAddReplyFiles}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                disabled={replyFiles.length >= MAX_ATTACHMENTS_PER_EVENT}
                onClick={() => replyFileInputRef.current?.click()}
              >
                <Icon name="attach_file" size={18} />
                <span>
                  Anexar PDF ou Imagem ({replyFiles.length}/{MAX_ATTACHMENTS_PER_EVENT})
                </span>
              </button>
              <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                PDF, JPG, PNG ou WEBP · até 10 MB por arquivo (armazenamento privado)
              </span>
            </div>

            {replyFiles.length > 0 && (
              <div className="eproc-pending-files">
                {replyFiles.map((file, idx) => (
                  <span key={`${file.name}-${idx}`} className="eproc-pending-file-chip">
                    <Icon name={getAttachmentIcon(file.type)} size={16} />
                    <span>{file.name}</span>
                    <small>({formatFileSize(file.size)})</small>
                    <button
                      type="button"
                      className="eproc-chip-remove"
                      aria-label={`Remover ${file.name}`}
                      onClick={() => handleRemoveReplyFile(idx)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
            <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={submittingReply}>
              <Icon name="send" size={18} />
              <span>{submittingReply ? 'Enviando manifestação...' : 'Enviar Manifestação'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Visualização da Avaliação no /back */}
      {viewerRole === 'admin' && demand.evaluation && (
        <section className="m3-card m3-card--gold" aria-label="Avaliação do solicitante" style={{ display: 'grid', gap: '0.45rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span className="eproc-stars-readonly">
              {[1, 2, 3, 4, 5].map((star) => (
                <Icon
                  key={star}
                  name="star"
                  filled={star <= demand.evaluation!.rating}
                  size={20}
                  className={star <= demand.evaluation!.rating ? 'eproc-star--active' : 'eproc-star--muted'}
                />
              ))}
            </span>
            <strong>
              Avaliação do Solicitante: {demand.evaluation.rating}/5 ({DEMAND_RATING_LABELS[demand.evaluation.rating]})
            </strong>
          </div>
          {demand.evaluation.comment && <p style={{ margin: 0 }}>“{demand.evaluation.comment}”</p>}
          <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>
            Registrada em {formatDemandDateTime(demand.evaluation.submittedAt)}
          </span>
        </section>
      )}

      <M3Dialog
        open={Boolean(editingEvent)}
        title={editingEvent ? `Editar Evento #${editingEvent.sequence}` : 'Editar Evento'}
        onClose={() => setEditingEvent(null)}
      >
        {editingEvent && (
          <form onSubmit={handleSaveEventEdit} style={{ display: 'grid', gap: '1rem' }}>
            <div className="m3-field">
              <label htmlFor="edit-event-title">Título do evento</label>
              <input
                id="edit-event-title"
                type="text"
                className="m3-input"
                required
                minLength={2}
                maxLength={160}
                value={editEventTitle}
                onChange={(e) => setEditEventTitle(e.target.value)}
              />
            </div>
            <div className="m3-field">
              <label htmlFor="edit-event-message">Conteúdo / despacho</label>
              <textarea
                id="edit-event-message"
                className="m3-textarea"
                required
                minLength={2}
                maxLength={4000}
                style={{ minBlockSize: '7.5rem' }}
                value={editEventMessage}
                onChange={(e) => setEditEventMessage(e.target.value)}
              />
            </div>
            {editingEvent.type === 'solicitacao' && (
              <>
                <div className="m3-field">
                  <label htmlFor="edit-event-items">Itens solicitados (um por linha)</label>
                  <textarea
                    id="edit-event-items"
                    className="m3-textarea"
                    style={{ minBlockSize: '4.5rem' }}
                    value={editEventItemsText}
                    onChange={(e) => setEditEventItemsText(e.target.value)}
                  />
                </div>
                <div className="m3-field">
                  <label htmlFor="edit-event-due">Prazo sugerido (opcional)</label>
                  <input
                    id="edit-event-due"
                    type="date"
                    className="m3-input"
                    value={editEventDueDate}
                    onChange={(e) => setEditEventDueDate(e.target.value)}
                  />
                </div>
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                onClick={() => setEditingEvent(null)}
                disabled={savingEventEdit}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="m3-btn m3-btn--filled btn-primary-25d"
                disabled={savingEventEdit}
              >
                <Icon name="save" size={18} />
                <span>{savingEventEdit ? 'Salvando...' : 'Salvar alterações'}</span>
              </button>
            </div>
          </form>
        )}
      </M3Dialog>

      <M3Dialog
        open={Boolean(deletingEvent)}
        title={deletingEvent ? `Excluir Evento #${deletingEvent.sequence}` : 'Excluir Evento'}
        onClose={() => setDeletingEvent(null)}
      >
        {deletingEvent && (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <p style={{ margin: 0 }}>
              Tem certeza que deseja excluir o evento <strong>#{deletingEvent.sequence} — {deletingEvent.title}</strong>?
              Os eventos restantes serão renumerados automaticamente.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                onClick={() => setDeletingEvent(null)}
                disabled={deletingEventPending}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="m3-btn m3-btn--filled"
                style={{ background: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error)' }}
                disabled={deletingEventPending}
                onClick={() => void handleConfirmDeleteEvent()}
              >
                <Icon name="delete" size={18} />
                <span>{deletingEventPending ? 'Excluindo...' : 'Excluir evento'}</span>
              </button>
            </div>
          </div>
        )}
      </M3Dialog>
    </article>
  );
}
