import { Icon } from '../../Icon';
import { MEETING_TYPE_LABELS } from '../../../lib/minutesService';
import { formatShortDatePtBr } from '../../../lib/abntAtaPdfExporter';
import type { MeetingMinute } from '../../../types/domain';

interface MinutesListSidebarProps {
  minutes: MeetingMinute[];
  selectedId: string;
  openDemandsCount: number;
  driveUrl: string;
  savingDriveUrl: boolean;
  onChangeDriveUrl: (nextUrl: string) => void;
  onSaveDriveUrl: () => void;
  onSelect: (id: string) => void;
  onCreateNew: () => void;
  onCreateNewWithOpenDemands: () => void;
  onOpenCertificatesModal: () => void;
  onRequestDelete: (minute: MeetingMinute) => void;
}

export function MinutesListSidebar({
  minutes,
  selectedId,
  openDemandsCount,
  driveUrl,
  savingDriveUrl,
  onChangeDriveUrl,
  onSaveDriveUrl,
  onSelect,
  onCreateNew,
  onCreateNewWithOpenDemands,
  onOpenCertificatesModal,
  onRequestDelete,
}: MinutesListSidebarProps) {
  return (
    <aside className="m3-card" style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Atas Registradas ({minutes.length})</h2>
          <span className="text-muted" style={{ fontSize: '0.8rem' }}>
            Rascunhos e atas publicadas na Transparência
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '40px', paddingInline: '0.95rem' }}
            onClick={onOpenCertificatesModal}
          >
            <Icon name="workspace_premium" size={18} />
            <span>Certificados de Fim de Gestão</span>
          </button>
          {openDemandsCount > 0 && (
            <button
              type="button"
              className="m3-btn m3-btn--tonal"
              style={{ minBlockSize: '40px', paddingInline: '1rem' }}
              onClick={onCreateNewWithOpenDemands}
              title="Criar nova ata já importando as demandas em aberto de /back/demandas como pautas"
            >
              <Icon name="playlist_add" size={19} />
              <span>Nova Ata + Demandas ({openDemandsCount})</span>
            </button>
          )}
          <button
            type="button"
            className="minutes-btn-blue-25d"
            style={{ minBlockSize: '40px', paddingInline: '1.05rem' }}
            onClick={onCreateNew}
          >
            <Icon name="add_circle" size={18} />
            <span>Nova Ata & Chamada</span>
          </button>
        </div>
      </div>

      {minutes.length === 0 ? (
        <div
          className="m3-card m3-card--tonal"
          style={{ padding: '1.25rem', textAlign: 'center', display: 'grid', gap: '0.4rem', justifyItems: 'center' }}
        >
          <Icon name="description" size={32} />
          <strong>Nenhuma ata criada ainda</strong>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
            Clique em &ldquo;Nova Ata &amp; Chamada&rdquo; para importar os membros da gestão mais recente e iniciar as pautas.
          </p>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(16.5rem, 1fr))',
            gap: '0.65rem',
          }}
        >
          {minutes.map((item) => {
            const isSelected = item.id === selectedId;
            const isPublished = item.status === 'published';
            const hasPendingEdits =
              isPublished &&
              item.publishedSnapshotUpdatedAt &&
              item.updatedAt > item.publishedSnapshotUpdatedAt;
            const presentCount = item.attendance.filter((a) => a.status === 'presente').length;

            return (
              <div
                key={item.id}
                className="m3-card"
                style={{
                  padding: '0.85rem 1rem',
                  display: 'grid',
                  gap: '0.5rem',
                  borderColor: isSelected ? '#3b82f7' : undefined,
                  boxShadow: isSelected ? '0 0 0 2px rgba(59, 130, 247, 0.28)' : undefined,
                  background: isSelected ? '#f5f9ff' : undefined,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      textAlign: 'start',
                      cursor: 'pointer',
                      flex: 1,
                      display: 'grid',
                      gap: '0.22rem',
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                      <span
                        className={`m3-badge ${isPublished ? 'm3-badge--success' : 'm3-badge--gold'}`}
                        style={{ fontSize: '0.7rem' }}
                      >
                        <Icon name={isPublished ? 'public' : 'edit_document'} size={13} />
                        <span>{isPublished ? 'Publicada' : 'Rascunho'}</span>
                      </span>
                      {hasPendingEdits && (
                        <span className="m3-badge m3-badge--blue" style={{ fontSize: '0.68rem' }}>
                          Edição pendente
                        </span>
                      )}
                    </div>
                    <strong style={{ fontSize: '0.92rem', color: 'var(--md-sys-color-on-surface)' }}>
                      {item.title || `Ata nº ${item.ataNumber} — ${MEETING_TYPE_LABELS[item.meetingType]}`}
                    </strong>
                    <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                      {formatShortDatePtBr(item.meetingDate)} · {item.agendas.length} pauta(s) · {presentCount} presente(s)
                    </span>
                  </button>

                  <button
                    type="button"
                    className="m3-icon-btn"
                    title="Excluir esta ata"
                    aria-label={`Excluir ${item.title || `ata ${item.ataNumber}`}`}
                    style={{
                      minInlineSize: '34px',
                      minBlockSize: '34px',
                      color: 'var(--md-sys-color-error)',
                    }}
                    onClick={() => onRequestDelete(item)}
                  >
                    <Icon name="delete" size={17} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.6rem',
          alignItems: 'end',
          paddingBlockStart: '0.75rem',
          borderBlockStart: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        <div className="m3-field" style={{ flex: '1 1 18rem', margin: 0 }}>
          <label htmlFor="drive-minutes-url" style={{ fontSize: '0.8rem' }}>
            Acervo Histórico no Google Drive (link público exibido na Transparência)
          </label>
          <input
            id="drive-minutes-url"
            type="url"
            className="m3-input"
            style={{ minBlockSize: '38px', fontSize: '0.86rem' }}
            placeholder="https://drive.google.com/drive/folders/..."
            value={driveUrl}
            onChange={(e) => onChangeDriveUrl(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="m3-btn m3-btn--outlined"
          style={{ minBlockSize: '38px', paddingInline: '0.9rem', fontSize: '0.84rem' }}
          disabled={savingDriveUrl}
          onClick={onSaveDriveUrl}
        >
          <Icon name="folder_shared" size={17} />
          <span>{savingDriveUrl ? 'Salvando...' : 'Salvar Link do Drive'}</span>
        </button>
      </div>
    </aside>
  );
}
