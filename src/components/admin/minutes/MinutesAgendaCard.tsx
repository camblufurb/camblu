import { useId } from 'react';
import { Icon } from '../../Icon';
import { MagicPenIcon } from './MagicPenIcon';
import type { AgendaEditorTab, MeetingAgendaItem } from '../../../types/domain';

interface MinutesAgendaCardProps {
  index: number;
  totalCount: number;
  item: MeetingAgendaItem;
  isGenerating: boolean;
  onUpdate: (patch: Partial<MeetingAgendaItem>) => void;
  onFormatWithAi: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
}

export function MinutesAgendaCard({
  index,
  totalCount,
  item,
  isGenerating,
  onUpdate,
  onFormatWithAi,
  onMoveUp,
  onMoveDown,
  onRemove,
}: MinutesAgendaCardProps) {
  const titleInputId = useId();
  const textareaId = useId();
  const isFinalTab = item.activeTab === 'final';
  const hasFormattedText = Boolean(item.formattedText.trim());

  const handleSelectTab = (tab: AgendaEditorTab) => {
    if (isGenerating) return;
    onUpdate({ activeTab: tab });
  };

  return (
    <article
      className="m3-card"
      style={{
        display: 'grid',
        gap: '0.95rem',
        borderColor: isGenerating ? 'rgba(139, 92, 246, 0.55)' : undefined,
      }}
    >
      {/* Linha superior: selo de ordem + título da pauta + reordenar/excluir */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.65rem' }}>
        <span
          className="m3-badge"
          style={{
            background: '#3b82f7',
            color: '#ffffff',
            fontSize: '0.78rem',
            padding: '0.32rem 0.78rem',
          }}
        >
          Pauta {index + 1}
        </span>

        <div style={{ flex: '1 1 16rem', minInlineSize: 0 }}>
          <label htmlFor={titleInputId} className="visually-hidden">
            Título da Pauta {index + 1}
          </label>
          <input
            id={titleInputId}
            type="text"
            className="m3-input"
            placeholder={`Título da pauta ${index + 1} (ex.: Organização da XXIII SECIMED, Repasse Financeiro...)`}
            value={item.title}
            disabled={isGenerating}
            onChange={(e) => onUpdate({ title: e.target.value })}
            style={{ minBlockSize: '42px', fontWeight: 650 }}
          />
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
          <button
            type="button"
            className="m3-icon-btn"
            style={{ minInlineSize: '36px', minBlockSize: '36px', color: '#3b82f7' }}
            disabled={index === 0 || isGenerating}
            onClick={onMoveUp}
            title="Subir pauta"
            aria-label={`Mover pauta ${index + 1} para cima`}
          >
            <Icon name="arrow_upward" size={17} />
          </button>
          <button
            type="button"
            className="m3-icon-btn"
            style={{ minInlineSize: '36px', minBlockSize: '36px', color: '#3b82f7' }}
            disabled={index === totalCount - 1 || isGenerating}
            onClick={onMoveDown}
            title="Descer pauta"
            aria-label={`Mover pauta ${index + 1} para baixo`}
          >
            <Icon name="arrow_downward" size={17} />
          </button>
          {totalCount > 1 && (
            <button
              type="button"
              className="m3-icon-btn"
              style={{ minInlineSize: '36px', minBlockSize: '36px', color: 'var(--md-sys-color-error)' }}
              disabled={isGenerating}
              onClick={onRemove}
              title="Remover pauta"
              aria-label={`Remover pauta ${index + 1}`}
            >
              <Icon name="delete" size={17} />
            </button>
          )}
        </div>
      </div>

      {/* Barra de ferramentas: abas segmentadas (Anotações | Texto Final) + botão Caneta Mágica */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
        }}
      >
        <nav
          className="minutes-segmented-tabs"
          role="tablist"
          aria-label={`Visualização do texto da pauta ${index + 1}`}
          data-second={isFinalTab ? 'true' : 'false'}
          data-ai-second="true"
        >
          <div className="minutes-segmented-indicator" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            className="minutes-segmented-btn"
            aria-selected={!isFinalTab}
            disabled={isGenerating}
            onClick={() => handleSelectTab('notes')}
          >
            <Icon name="edit_note" size={17} />
            <span>Anotações</span>
          </button>
          <button
            type="button"
            role="tab"
            className="minutes-segmented-btn"
            aria-selected={isFinalTab}
            disabled={isGenerating}
            onClick={() => handleSelectTab('final')}
          >
            <MagicPenIcon size={15} />
            <span>Texto Final{hasFormattedText ? ' (Pronto)' : ''}</span>
          </button>
        </nav>

        <button
          type="button"
          className="minutes-btn-ai-25d minutes-btn-ai-icon"
          disabled={isGenerating || (!item.notes.trim() && !item.title.trim())}
          onClick={onFormatWithAi}
          title="Arrumar anotações em descrição formal para ata institucional"
        >
          <MagicPenIcon size={18} />
          <span>{isGenerating ? 'Arrumando texto...' : 'Arrumar texto'}</span>
        </button>
      </div>

      {/* Caixa de texto ou skeleton de IA em azul-claro e roxo durante a geração */}
      {isGenerating ? (
        <div
          className="minutes-ai-skeleton-box"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <span className="minutes-ai-skeleton-badge">
            <MagicPenIcon size={14} />
            <span>Estruturando redação institucional da ata...</span>
          </span>
          <div className="minutes-ai-skeleton-line" style={{ inlineSize: '94%' }} />
          <div className="minutes-ai-skeleton-line" style={{ inlineSize: '88%' }} />
          <div className="minutes-ai-skeleton-line" style={{ inlineSize: '91%' }} />
          <div className="minutes-ai-skeleton-line" style={{ inlineSize: '64%' }} />
        </div>
      ) : (
        <div key={item.activeTab} className="minutes-tab-panel" style={{ display: 'grid', gap: '0.35rem' }}>
          <label htmlFor={textareaId} className="visually-hidden">
            {isFinalTab
              ? `Texto final institucional da pauta ${index + 1}`
              : `Anotações da reunião para a pauta ${index + 1}`}
          </label>
          <textarea
            id={textareaId}
            className="m3-textarea"
            rows={5}
            placeholder={
              isFinalTab
                ? 'O texto formal em padrão de ata institucional aparecerá aqui (você também pode editar livremente antes de publicar)...'
                : 'Escreva as anotações livres desta pauta durante a reunião (tópicos discutidos, decisões, responsáveis, prazos, valores)...'
            }
            value={isFinalTab ? item.formattedText : item.notes}
            onChange={(e) =>
              onUpdate(
                isFinalTab
                  ? { formattedText: e.target.value }
                  : { notes: e.target.value },
              )
            }
            style={{
              minBlockSize: '9.25rem',
              borderColor: isFinalTab && hasFormattedText ? 'rgba(124, 58, 237, 0.48)' : undefined,
              background: isFinalTab ? '#fcfaff' : undefined,
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.78rem' }}>
            <span className="text-muted">
              {isFinalTab
                ? 'Exibindo o texto formal que será impresso no PDF ABNT e publicado na Transparência.'
                : 'Rascunho interno de anotações (visível apenas no /back). Clique na caneta mágica para converter.'}
            </span>
            {item.formattedAt && (
              <span style={{ color: '#6d28d9', fontWeight: 600 }}>
                Redação formal gerada às {new Date(item.formattedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
