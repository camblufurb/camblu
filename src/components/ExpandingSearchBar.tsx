import React, { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { Icon } from './Icon';

interface ExpandingSearchBarProps {
  id?: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  ariaLabel: string;
  align?: 'start' | 'end';
  maxWidth?: string;
  defaultOpen?: boolean;
}

/**
 * Barra de busca inline reutilizável com transição GPU-composited "Icon to Search Bar"
 * (clip-path + transform + opacity, zero reflow e recorte seguro contra overflow horizontal).
 */
export function ExpandingSearchBar({
  id,
  value,
  onChange,
  placeholder = 'Pesquisar...',
  ariaLabel,
  align = 'start',
  maxWidth = '24rem',
  defaultOpen = false,
}: ExpandingSearchBarProps) {
  const generatedId = useId();
  const inputId = id || `esb-${generatedId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(defaultOpen || value.trim().length > 0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const isExpanded = open || value.length > 0;

  useEffect(() => {
    if (value.length > 0 && !open) {
      setOpen(true);
    }
  }, [value, open]);

  // Fecha automaticamente se o campo ficar vazio ao clicar fora
  useEffect(() => {
    if (!isExpanded || value.length > 0) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isExpanded, value.length]);

  const handleOpen = () => {
    setOpen(true);
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  };

  const handleCollapse = (restoreFocus = false) => {
    if (value.length > 0) {
      onChange('');
    }
    setOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCollapse(true);
    }
  };

  return (
    <div
      ref={wrapRef}
      className="esb-anchor"
      data-align={align}
      data-open={isExpanded}
      style={{ '--esb-max-w': maxWidth } as CSSProperties}
    >
      <div className="esb-shell" data-align={align} data-open={isExpanded}>
        <div className="esb-focus-ring" aria-hidden="true" />

        <div className="esb-shadow-wrap" aria-hidden="true">
          <div className="esb-shadow-fill" />
        </div>

        <div className="esb-pill-clip">
          <div className="esb-surface" aria-hidden="true" />

          <div className="esb-rim" aria-hidden="true">
            <div className="esb-rim-moving-track">
              <div className="esb-rim-moving-cap" />
            </div>
            <div className="esb-rim-mid" />
            <div className="esb-rim-fixed-cap" />
          </div>

          <div className="esb-icon-track">
            <button
              ref={triggerRef}
              type="button"
              className="esb-trigger"
              aria-label={ariaLabel}
              title={ariaLabel}
              aria-expanded={isExpanded}
              aria-controls={inputId}
              tabIndex={isExpanded ? -1 : 0}
              onClick={handleOpen}
            >
              <span className="esb-icon-glyph">
                <Icon name="search" size={20} />
              </span>
            </button>
          </div>

          <input
            ref={inputRef}
            id={inputId}
            type="search"
            autoComplete="off"
            spellCheck={false}
            className="esb-input"
            aria-label={ariaLabel}
            placeholder={placeholder}
            value={value}
            tabIndex={isExpanded ? 0 : -1}
            aria-hidden={!isExpanded}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => {
              if (!open) setOpen(true);
            }}
            onKeyDown={handleKeyDown}
          />

          <div className="esb-tail" aria-hidden={!isExpanded} inert={!isExpanded || undefined}>
            {value.length > 0 && (
              <button
                type="button"
                className="portal-search-action-btn"
                aria-label="Limpar busca"
                title="Limpar busca"
                tabIndex={isExpanded ? 0 : -1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange('');
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                <Icon name="backspace" size={16} />
              </button>
            )}
            <button
              type="button"
              className="portal-search-action-btn"
              aria-label="Recolher busca"
              title="Recolher (Esc)"
              tabIndex={isExpanded ? 0 : -1}
              onClick={() => handleCollapse(true)}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
