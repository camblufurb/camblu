import { useEffect, useId, useState } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { useToast } from '../../ToastProvider';
import { MagicPenIcon } from '../minutes/MagicPenIcon';
import { GESTAO_CARGO_OPTIONS } from '../../../data/gestoes';
import { validateBulkGestaoMembers } from '../../../lib/directorsService';
import {
  GESTAO_BULK_TEMPLATE_MESSAGE,
  parseBulkGestaoMembersText,
  type ValidatedBulkGestaoEntry,
} from '../../../lib/gestaoBulkParser';
import { digitsOnly, formatCpf, isValidCpf, isValidEmailStrict } from '../../../lib/validators';
import type { GestaoCargo, GestaoPrivateMeta, GestaoTerm } from '../../../types/domain';

export interface BulkGestaoApplyRow extends ValidatedBulkGestaoEntry {
  cargo: GestaoCargo;
}

interface GestaoBulkUpdateDialogProps {
  open: boolean;
  onClose: () => void;
  activeGestao?: GestaoTerm;
  activePrivateMeta?: GestaoPrivateMeta;
  onApplyBulk: (rows: BulkGestaoApplyRow[]) => Promise<void>;
}

export function GestaoBulkUpdateDialog({
  open,
  onClose,
  activeGestao,
  activePrivateMeta,
  onApplyBulk,
}: GestaoBulkUpdateDialogProps) {
  const { notify } = useToast();
  const textareaId = useId();

  const [rawText, setRawText] = useState('');
  const [validating, setValidating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rows, setRows] = useState<BulkGestaoApplyRow[]>([]);
  const [hasValidated, setHasValidated] = useState(false);

  useEffect(() => {
    if (!open) {
      setRawText('');
      setRows([]);
      setHasValidated(false);
      setValidating(false);
      setApplying(false);
    }
  }, [open]);

  const handleCopyTemplate = async () => {
    try {
      await navigator.clipboard.writeText(GESTAO_BULK_TEMPLATE_MESSAGE);
      notify('Mensagem padrão copiada! Agora cole no grupo da gestão.');
    } catch {
      notify('Não foi possível copiar automaticamente — selecione o texto manualmente.', 'info');
    }
  };

  const handleExtractAndValidate = async () => {
    if (!activeGestao || validating) return;
    const trimmed = rawText.trim();
    if (!trimmed) {
      notify('Cole as respostas dos integrantes antes de extrair.', 'info');
      return;
    }

    setValidating(true);
    try {
      const draftEntries = parseBulkGestaoMembersText(trimmed);
      const res = await validateBulkGestaoMembers({
        rawText: trimmed,
        draftEntries,
        existingMembers: activeGestao.members,
        membersMeta: activePrivateMeta?.membersMeta || {},
      });

      const mapped: BulkGestaoApplyRow[] = res.entries.map((entry) => {
        const matchedMember = entry.matchedMemberId
          ? activeGestao.members.find((m) => m.id === entry.matchedMemberId)
          : undefined;
        return {
          ...entry,
          cargo: matchedMember?.cargo || 'Diretoria de Eventos',
        };
      });

      setRows(mapped);
      setHasValidated(true);

      if (mapped.length === 0) {
        notify('Nenhum dado no formato "Nome Completo, CPF, email" foi identificado.', 'info');
      } else {
        const updateCount = mapped.filter((r) => r.action === 'update').length;
        const addCount = mapped.filter((r) => r.action === 'add').length;
        notify(
          `Extração validada: ${addCount} novo(s) integrante(s) e ${updateCount} atualização(ões) detectadas.`,
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao extrair e validar respostas.', 'error');
    } finally {
      setValidating(false);
    }
  };

  const updateRowField = (
    idx: number,
    patch: Partial<Pick<BulkGestaoApplyRow, 'name' | 'cpf' | 'email' | 'cargo'>>,
  ) => {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const nextName = patch.name !== undefined ? patch.name : row.name;
        const nextCpf = patch.cpf !== undefined ? digitsOnly(patch.cpf).slice(0, 11) : row.cpf;
        const nextEmail = patch.email !== undefined ? patch.email.trim().toLowerCase() : row.email;
        const cpfValid = isValidCpf(nextCpf);
        const emailValid = isValidEmailStrict(nextEmail);
        const issues: string[] = [];
        if (nextName.trim().length < 3 || !nextName.trim().includes(' ')) {
          issues.push('Verifique o nome completo');
        }
        if (!cpfValid) issues.push(nextCpf ? 'CPF inválido' : 'CPF ausente');
        if (!emailValid) issues.push(nextEmail ? 'E-mail inválido' : 'E-mail ausente');
        return {
          ...row,
          ...patch,
          cpf: nextCpf,
          email: nextEmail,
          cpfValid,
          emailValid,
          issues,
        };
      }),
    );
  };

  const removeRow = (idx: number) => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleConfirmApply = async () => {
    if (!activeGestao || rows.length === 0 || applying) return;
    const validRows = rows.filter((r) => r.name.trim().length >= 2);
    if (validRows.length === 0) {
      notify('Adicione ou corrija ao menos um integrante válido para aplicar.', 'info');
      return;
    }
    setApplying(true);
    try {
      await onApplyBulk(validRows);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <M3Dialog
      open={open}
      onClose={() => !validating && !applying && onClose()}
      title={`Atualizar em Massa — ${activeGestao?.chapaName || 'Gestão'}`}
      wide
    >
      <div style={{ display: 'grid', gap: '1.15rem' }}>
        {/* Passo 1: Mensagem Padrão para Grupo */}
        <section
          className="m3-card m3-card--tonal"
          style={{ padding: '1rem 1.1rem', display: 'grid', gap: '0.65rem' }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.94rem' }}>
              <Icon name="forum" size={18} />
              <span>1. Mensagem padrão para enviar no grupo da gestão</span>
            </strong>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              style={{ minBlockSize: '36px', paddingInline: '0.85rem', fontSize: '0.82rem' }}
              onClick={() => void handleCopyTemplate()}
            >
              <Icon name="content_copy" size={16} />
              <span>Copiar mensagem</span>
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              padding: '0.75rem 0.9rem',
              borderRadius: 'var(--md-sys-shape-corner-md)',
              background: '#ffffff',
              border: '1px solid var(--md-sys-color-outline-variant)',
              whiteSpace: 'pre-wrap',
              fontFamily: 'inherit',
              fontSize: '0.83rem',
              lineHeight: 1.45,
              color: 'var(--md-sys-color-on-surface)',
              userSelect: 'all',
            }}
          >
            {GESTAO_BULK_TEMPLATE_MESSAGE}
          </pre>
        </section>

        {/* Passo 2: Espaço para colar respostas */}
        <section style={{ display: 'grid', gap: '0.65rem' }}>
          <div className="m3-field" style={{ margin: 0 }}>
            <label htmlFor={textareaId}>
              2. Cole aqui as respostas enviadas pelos integrantes (formato: Nome Completo, CPF, email)
            </label>
            <textarea
              id={textareaId}
              className="m3-textarea"
              rows={6}
              disabled={validating || applying}
              placeholder={
                'Maria Eduarda Silva, 123.456.789-00, maria.silva@gmail.com\nJoão Pedro Santos, 98765432100, joao.pedro@gmail.com'
              }
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem' }}>
            <span className="text-muted" style={{ fontSize: '0.8rem' }}>
              A extração identifica membros já cadastrados (atualizando nome, CPF e e-mail) e adiciona os que faltam, com validação automática inteligente.
            </span>
            <button
              type="button"
              className="minutes-btn-ai-25d"
              disabled={validating || applying || !rawText.trim()}
              onClick={() => void handleExtractAndValidate()}
            >
              <MagicPenIcon size={17} />
              <span>{validating ? 'Extraindo e validando...' : 'Extrair e Validar Respostas'}</span>
            </button>
          </div>
        </section>

        {/* Passo 3: Prévia validada */}
        {hasValidated && (
          <section style={{ display: 'grid', gap: '0.75rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
              <strong style={{ fontSize: '0.96rem' }}>
                3. Conferência da Extração ({rows.length} registro(s))
              </strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                <span className="m3-badge m3-badge--success">
                  Novos: {rows.filter((r) => r.action === 'add').length}
                </span>
                <span className="m3-badge m3-badge--blue">
                  Atualizações: {rows.filter((r) => r.action === 'update').length}
                </span>
              </div>
            </div>

            {rows.length === 0 ? (
              <div className="m3-card m3-card--tonal" style={{ textAlign: 'center', padding: '1.2rem' }}>
                <p className="text-muted" style={{ margin: 0 }}>
                  Nenhum integrante extraído. Verifique se as respostas contêm Nome Completo, CPF e e-mail.
                </p>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: '0.6rem', maxBlockSize: '340px', overflowY: 'auto', paddingInlineEnd: '0.2rem' }}>
                {rows.map((row, idx) => (
                  <div
                    key={`${row.matchedMemberId || 'new'}-${idx}`}
                    className="m3-card m3-card--tonal"
                    style={{ padding: '0.85rem 1rem', display: 'grid', gap: '0.55rem' }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                        <span className={`m3-badge ${row.action === 'update' ? 'm3-badge--blue' : 'm3-badge--success'}`}>
                          <Icon name={row.action === 'update' ? 'sync' : 'person_add'} size={13} />
                          <span>{row.action === 'update' ? 'Atualizar existente' : 'Adicionar novo'}</span>
                        </span>
                        <span className={`m3-badge ${row.cpfValid ? 'm3-badge--success' : 'm3-badge--error'}`}>
                          {row.cpfValid ? 'CPF válido' : 'CPF inválido/ausente'}
                        </span>
                        <span className={`m3-badge ${row.emailValid ? 'm3-badge--success' : 'm3-badge--error'}`}>
                          {row.emailValid ? 'E-mail válido' : 'E-mail inválido'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="m3-icon-btn"
                        aria-label={`Remover linha ${idx + 1}`}
                        onClick={() => removeRow(idx)}
                        style={{ minInlineSize: '32px', minBlockSize: '32px', color: 'var(--md-sys-color-error)' }}
                      >
                        <Icon name="close" size={16} />
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(11.5rem, 1fr))', gap: '0.5rem' }}>
                      <input
                        type="text"
                        className="m3-input"
                        aria-label={`Nome completo da linha ${idx + 1}`}
                        placeholder="Nome completo"
                        value={row.name}
                        onChange={(e) => updateRowField(idx, { name: e.target.value })}
                        style={{ minBlockSize: '38px', fontSize: '0.84rem' }}
                      />
                      <input
                        type="text"
                        className="m3-input"
                        aria-label={`CPF da linha ${idx + 1}`}
                        placeholder="000.000.000-00"
                        value={formatCpf(row.cpf)}
                        onChange={(e) => updateRowField(idx, { cpf: e.target.value })}
                        style={{ minBlockSize: '38px', fontSize: '0.84rem' }}
                      />
                      <input
                        type="email"
                        className="m3-input"
                        aria-label={`E-mail Google da linha ${idx + 1}`}
                        placeholder="email@gmail.com"
                        value={row.email}
                        onChange={(e) => updateRowField(idx, { email: e.target.value })}
                        style={{ minBlockSize: '38px', fontSize: '0.84rem' }}
                      />
                      <select
                        className="m3-select"
                        aria-label={`Cargo da linha ${idx + 1}`}
                        value={row.cargo}
                        onChange={(e) => updateRowField(idx, { cargo: e.target.value as GestaoCargo })}
                        style={{ minBlockSize: '38px', fontSize: '0.84rem' }}
                      >
                        {GESTAO_CARGO_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>

                    {row.issues.length > 0 && (
                      <span style={{ fontSize: '0.76rem', color: 'var(--md-sys-color-error)', fontWeight: 600 }}>
                        Atenção: {row.issues.join(' · ')}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            disabled={validating || applying}
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="minutes-btn-blue-25d"
            disabled={validating || applying || rows.length === 0}
            onClick={() => void handleConfirmApply()}
          >
            <Icon name="check_circle" size={18} />
            <span>
              {applying ? 'Salvando na gestão...' : `Aplicar na Gestão (${rows.length})`}
            </span>
          </button>
        </div>
      </div>
    </M3Dialog>
  );
}
