import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { DEMAND_STATUS_META } from '../../../lib/demands';
import { mergeDemandsAdmin } from '../../../lib/demandsService';
import type { DemandSubmission } from '../../../types/domain';

interface AdminDemandsMergeDialogProps {
  open: boolean;
  onClose: () => void;
  demands: DemandSubmission[];
  initialDemand?: DemandSubmission | null;
  mulherUnlocked: boolean;
  onMerged: (unifiedDemand: DemandSubmission, mergedSourceIds: string[], notifiedCount: number) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

/**
 * Diálogo modal modular para unificação de múltiplas demandas sobre o mesmo assunto em um processo único,
 * preservando a linha do tempo, anexos e o acesso de todos os solicitantes originais.
 */
export function AdminDemandsMergeDialog({
  open,
  onClose,
  demands,
  initialDemand,
  mulherUnlocked,
  onMerged,
  onNotify,
}: AdminDemandsMergeDialogProps) {
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetId, setTargetId] = useState('');
  const [unifiedSubject, setUnifiedSubject] = useState('');
  const [unifiedTurma, setUnifiedTurma] = useState('');
  const [mergeNote, setMergeNote] = useState('');
  const [notifyParticipants, setNotifyParticipants] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const eligibleDemands = useMemo(
    () => demands.filter((d) => !d.mergedIntoId && (!d.confidential || mulherUnlocked)),
    [demands, mulherUnlocked],
  );

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setMergeNote('');
    setNotifyParticipants(true);
    if (initialDemand && !initialDemand.mergedIntoId && (!initialDemand.confidential || mulherUnlocked)) {
      setSelectedIds([initialDemand.id]);
      setTargetId(initialDemand.id);
      setUnifiedSubject(initialDemand.subject || '');
      setUnifiedTurma(initialDemand.turma || '');
    } else {
      setSelectedIds([]);
      setTargetId('');
      setUnifiedSubject('');
      setUnifiedTurma('');
    }
  }, [open, initialDemand, mulherUnlocked]);

  const targetDemand = useMemo(
    () => eligibleDemands.find((d) => d.id === targetId) || null,
    [eligibleDemands, targetId],
  );

  // Impede misturar relatos sigilosos (CAMBLU Mulher) com demandas regulares
  const lockedConfidentialFlag = targetDemand?.confidential ?? null;

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return eligibleDemands.filter((d) => {
      if (lockedConfidentialFlag !== null && d.confidential !== lockedConfidentialFlag) {
        return false;
      }
      if (!q) return true;
      const text = [
        d.protocolNumber,
        d.subject || '',
        d.topic,
        d.message,
        d.senderName || '',
        d.senderEmail || '',
        d.turma || '',
      ]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });
  }, [eligibleDemands, lockedConfidentialFlag, search]);

  const selectedDemands = useMemo(
    () => eligibleDemands.filter((d) => selectedIds.includes(d.id)),
    [eligibleDemands, selectedIds],
  );

  const toggleSelect = (demand: DemandSubmission) => {
    const exists = selectedIds.includes(demand.id);
    if (exists) {
      const nextIds = selectedIds.filter((id) => id !== demand.id);
      setSelectedIds(nextIds);
      if (targetId === demand.id) {
        const nextTarget = eligibleDemands.find((d) => nextIds.includes(d.id));
        setTargetId(nextTarget?.id || '');
        if (nextTarget) {
          setUnifiedSubject(nextTarget.subject || '');
          setUnifiedTurma(nextTarget.turma || '');
        }
      }
      return;
    }

    if (selectedIds.length >= 21) {
      onNotify('Você pode unificar no máximo 21 protocolos de uma vez.', 'info');
      return;
    }

    const nextIds = [...selectedIds, demand.id];
    setSelectedIds(nextIds);
    if (!targetId) {
      setTargetId(demand.id);
      setUnifiedSubject(demand.subject || '');
      setUnifiedTurma(demand.turma || '');
    }
  };

  const handleChangeTarget = (nextTargetId: string) => {
    setTargetId(nextTargetId);
    const matched = eligibleDemands.find((d) => d.id === nextTargetId);
    if (matched) {
      if (!unifiedSubject.trim()) setUnifiedSubject(matched.subject || '');
      if (!unifiedTurma.trim() && matched.turma) setUnifiedTurma(matched.turma);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetDemand || selectedDemands.length < 2 || submitting) return;
    const sources = selectedDemands.filter((d) => d.id !== targetDemand.id);
    if (sources.length === 0) return;

    setSubmitting(true);
    try {
      const res = await mergeDemandsAdmin({
        target: targetDemand,
        sources,
        unifiedSubject: unifiedSubject.trim() || targetDemand.subject || undefined,
        unifiedTurma: unifiedTurma.trim() || null,
        mergeNote: mergeNote.trim() || undefined,
        notifyParticipants,
      });
      onMerged(res.demand, res.mergedSourceIds, res.notifiedCount);
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Não foi possível unificar as demandas.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <M3Dialog
      open={open}
      onClose={() => !submitting && onClose()}
      title="Unificar Demandas sobre o Mesmo Assunto"
      wide
    >
      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '1.05rem' }}>
        <p className="text-muted" style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5 }}>
          Selecione <strong>2 ou mais processos</strong> sobre o mesmo tema. Todos os anexos, movimentações e participantes
          serão reunidos em um único protocolo principal acessível por quem enviou qualquer uma das demandas.
        </p>

        <div className="m3-field" style={{ margin: 0 }}>
          <label htmlFor="merge-search">Filtrar processos disponíveis ({eligibleDemands.length})</label>
          <input
            id="merge-search"
            type="search"
            className="m3-input"
            placeholder="Buscar por protocolo, assunto, turma ou remetente..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div
          style={{
            display: 'grid',
            gap: '0.45rem',
            maxBlockSize: '230px',
            overflowY: 'auto',
            padding: '0.25rem',
            border: '1px solid var(--md-sys-color-outline-variant)',
            borderRadius: 'var(--md-sys-shape-corner-md)',
          }}
        >
          {filteredCandidates.length === 0 ? (
            <p className="text-muted" style={{ margin: '0.75rem', textAlign: 'center', fontSize: '0.85rem' }}>
              Nenhum processo compatível encontrado.
            </p>
          ) : (
            filteredCandidates.map((d) => {
              const checked = selectedIds.includes(d.id);
              const meta = DEMAND_STATUS_META[d.status];
              return (
                <label
                  key={d.id}
                  className="m3-card m3-card--tonal"
                  style={{
                    padding: '0.65rem 0.8rem',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.65rem',
                    cursor: 'pointer',
                    borderColor: checked ? 'var(--camblu-action-blue)' : undefined,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={submitting}
                    onChange={() => toggleSelect(d)}
                    style={{ marginTop: '0.2rem' }}
                  />
                  <div style={{ display: 'grid', gap: '0.2rem', flex: 1 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                      <code style={{ fontSize: '0.8rem', fontWeight: 700 }}>{d.protocolNumber}</code>
                      <span className={`m3-badge m3-badge--${meta.badgeTone}`} style={{ fontSize: '0.7rem' }}>
                        {meta.shortLabel}
                      </span>
                      <span className={`m3-badge ${d.confidential ? 'eproc-badge--mulher' : 'm3-badge--blue'}`} style={{ fontSize: '0.7rem' }}>
                        {d.topic}
                      </span>
                      {d.turma && <span className="m3-chip">Turma {d.turma}</span>}
                    </div>
                    <strong style={{ fontSize: '0.88rem' }}>{d.subject || d.message.slice(0, 90)}</strong>
                    <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                      {d.anonymous ? 'Anônimo (chave própria preservada)' : d.senderName || d.senderEmail || 'Identificado'}
                    </span>
                  </div>
                </label>
              );
            })
          )}
        </div>

        {selectedDemands.length >= 1 && (
          <div className="m3-card m3-card--tonal" style={{ padding: '0.9rem 1rem', display: 'grid', gap: '0.75rem' }}>
            <div className="grid-two">
              <div className="m3-field" style={{ margin: 0 }}>
                <label htmlFor="merge-target">Processo Principal (Destino)</label>
                <select
                  id="merge-target"
                  className="m3-select"
                  value={targetId}
                  disabled={submitting}
                  onChange={(e) => handleChangeTarget(e.target.value)}
                >
                  {selectedDemands.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.protocolNumber} — {d.subject || d.topic}
                    </option>
                  ))}
                </select>
              </div>
              <div className="m3-field" style={{ margin: 0 }}>
                <label htmlFor="merge-turma">Turma unificada (opcional)</label>
                <input
                  id="merge-turma"
                  type="text"
                  className="m3-input"
                  placeholder="Ex.: 63"
                  value={unifiedTurma}
                  onChange={(e) => setUnifiedTurma(e.target.value)}
                />
              </div>
            </div>

            <div className="m3-field" style={{ margin: 0 }}>
              <label htmlFor="merge-subject">Assunto unificado do processo</label>
              <input
                id="merge-subject"
                type="text"
                className="m3-input"
                maxLength={140}
                placeholder="Título claro descrevendo o assunto comum..."
                value={unifiedSubject}
                onChange={(e) => setUnifiedSubject(e.target.value)}
              />
            </div>

            <div className="m3-field" style={{ margin: 0 }}>
              <label htmlFor="merge-note">Despacho inicial da unificação (opcional)</label>
              <textarea
                id="merge-note"
                className="m3-textarea"
                rows={2}
                maxLength={1500}
                placeholder="Ex.: Demandas reunidas em processo único pela diretoria para encaminhamento conjunto ao colegiado."
                value={mergeNote}
                onChange={(e) => setMergeNote(e.target.value)}
              />
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.84rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={notifyParticipants}
                onChange={(e) => setNotifyParticipants(e.target.checked)}
              />
              <span>Notificar os remetentes identificados por e-mail sobre a unificação no protocolo principal</span>
            </label>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
          <span className="text-muted" style={{ fontSize: '0.82rem' }}>
            {selectedDemands.length} selecionado(s) · mínimo de 2 processos para unificar
          </span>
          <div style={{ display: 'flex', gap: '0.55rem' }}>
            <button type="button" className="m3-btn m3-btn--outlined" disabled={submitting} onClick={onClose}>
              Cancelar
            </button>
            <button
              type="submit"
              className="minutes-btn-blue-25d"
              disabled={submitting || selectedDemands.length < 2 || !targetDemand}
            >
              <Icon name="merge" size={18} />
              <span>{submitting ? 'Unificando...' : `Unificar (${selectedDemands.length})`}</span>
            </button>
          </div>
        </div>
      </form>
    </M3Dialog>
  );
}
