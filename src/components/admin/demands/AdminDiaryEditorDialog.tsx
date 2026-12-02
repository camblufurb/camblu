import { useRef } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { applyRedactedSelection } from './redactedText';
import type { DemandSubmission } from '../../../types/domain';

interface AdminDiaryEditorDialogProps {
  open: boolean;
  target: DemandSubmission | null;
  diaryIsPublic: boolean;
  diaryDemandText: string;
  diaryResText: string;
  savingDiary: boolean;
  redactingAi: boolean;
  confirmDeleteTarget: DemandSubmission | null;
  deletingDiary: boolean;
  onCloseEdit: () => void;
  onChangeIsPublic: (v: boolean) => void;
  onChangeDemandText: (v: string) => void;
  onChangeResText: (v: string) => void;
  onAiRedact: () => void;
  onSaveEdit: (e: React.FormEvent) => void;
  onCloseDelete: () => void;
  onConfirmDelete: () => void;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function AdminDiaryEditorDialog({
  open,
  target,
  diaryIsPublic,
  diaryDemandText,
  diaryResText,
  savingDiary,
  redactingAi,
  confirmDeleteTarget,
  deletingDiary,
  onCloseEdit,
  onChangeIsPublic,
  onChangeDemandText,
  onChangeResText,
  onAiRedact,
  onSaveEdit,
  onCloseDelete,
  onConfirmDelete,
  onNotify,
}: AdminDiaryEditorDialogProps) {
  const diaryDemandRef = useRef<HTMLTextAreaElement>(null);
  const diaryResRef = useRef<HTMLTextAreaElement>(null);

  return (
    <>
      <M3Dialog
        open={open}
        onClose={onCloseEdit}
        title={`Diário Oficial · ${target?.protocolNumber || ''}`}
        wide
      >
        {target && (
          <form onSubmit={onSaveEdit} style={{ display: 'grid', gap: '1rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 650, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={diaryIsPublic}
                onChange={(e) => onChangeIsPublic(e.target.checked)}
              />
              <span>Manter este processo publicado no Diário Oficial (/diario-oficial)</span>
            </label>

            {diaryIsPublic && (
              <>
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
                          { ref: diaryDemandRef, value: diaryDemandText, setter: onChangeDemandText },
                          { ref: diaryResRef, value: diaryResText, setter: onChangeResText },
                        ],
                        onNotify,
                      )
                    }
                  >
                    Aplicar [REDACTED] no texto selecionado
                  </button>
                </div>

                <div className="m3-field">
                  <label htmlFor="diary-edit-demand">Síntese pública da demanda</label>
                  <textarea
                    ref={diaryDemandRef}
                    id="diary-edit-demand"
                    className="m3-textarea"
                    style={{ minBlockSize: '5rem' }}
                    required={diaryIsPublic}
                    value={diaryDemandText}
                    onChange={(e) => onChangeDemandText(e.target.value)}
                  />
                </div>

                <div className="m3-field">
                  <label htmlFor="diary-edit-res">Resolução / encaminhamento público (opcional)</label>
                  <textarea
                    ref={diaryResRef}
                    id="diary-edit-res"
                    className="m3-textarea"
                    style={{ minBlockSize: '5rem' }}
                    value={diaryResText}
                    onChange={(e) => onChangeResText(e.target.value)}
                  />
                </div>
              </>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
              <button type="button" className="m3-btn m3-btn--outlined" onClick={onCloseEdit}>
                Cancelar
              </button>
              <button type="submit" className="m3-btn m3-btn--filled btn-primary-25d" disabled={savingDiary}>
                <Icon name="save" size={18} />
                <span>{savingDiary ? 'Salvando...' : diaryIsPublic ? 'Salvar no Diário Oficial' : 'Remover do Diário'}</span>
              </button>
            </div>
          </form>
        )}
      </M3Dialog>

      <M3Dialog
        open={Boolean(confirmDeleteTarget)}
        onClose={() => !deletingDiary && onCloseDelete()}
        title="Apagar publicação do Diário Oficial"
      >
        {confirmDeleteTarget && (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <p style={{ margin: 0, lineHeight: 1.55 }}>
              Deseja remover a publicação do protocolo <strong>{confirmDeleteTarget.protocolNumber}</strong> do
              Diário Oficial (<code>/diario-oficial</code>)? O processo interno e seus autos continuarão preservados no
              painel.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="m3-btn m3-btn--outlined"
                disabled={deletingDiary}
                onClick={onCloseDelete}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="m3-btn m3-btn--filled"
                style={{ backgroundColor: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error, #fff)' }}
                disabled={deletingDiary}
                onClick={onConfirmDelete}
              >
                <Icon name="delete" size={18} />
                <span>{deletingDiary ? 'Removendo...' : 'Apagar publicação'}</span>
              </button>
            </div>
          </div>
        )}
      </M3Dialog>
    </>
  );
}
