import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { LIGAS_SEED } from '../data/ligas';
import { isFirebaseConfigured } from '../lib/firebase';
import { buildPortalSearchEntries, filterPortalSearchEntries, normalizeSearchText } from '../lib/portalSearch';
import { Icon } from './Icon';

interface PortalSearchBarProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  headerInnerRef: React.RefObject<HTMLDivElement | null>;
}

const MOBILE_QUERY = '(max-width: 59.999rem)';

export function PortalSearchBar({ open, onOpen, onClose, headerInnerRef }: PortalSearchBarProps) {
  const { events, products, ligas } = useAppData();
  const navigate = useNavigate();
  const location = useLocation();
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const wasOpenRef = useRef(false);
  const shouldRestoreFocusRef = useRef(true);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [layoutVars, setLayoutVars] = useState<{ expandEnd: number; headerWidth: number } | null>(null);
  const [isMac, setIsMac] = useState(false);

  const baseId = useId();
  const listboxId = `${baseId}-results`;
  const inputId = `${baseId}-input`;

  useEffect(() => {
    if (typeof navigator !== 'undefined') {
      setIsMac(/Mac|iPhone|iPad|iPod/i.test(navigator.userAgent));
    }
  }, []);

  const allEntries = useMemo(() => {
    const activeLigas = isFirebaseConfigured ? ligas : ligas.length > 0 ? ligas : LIGAS_SEED;
    return buildPortalSearchEntries({ events, products, ligas: activeLigas });
  }, [events, products, ligas]);

  const hasQuery = normalizeSearchText(query).length > 0;
  const results = useMemo(() => filterPortalSearchEntries(allEntries, query), [allEntries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  // Mede a largura interna do cabeçalho para que no mobile a pílula ocupe todo o header-inner
  const measureGeometry = useCallback(() => {
    const anchorEl = anchorRef.current;
    const headerEl = headerInnerRef.current;
    if (!anchorEl || !headerEl || typeof window === 'undefined') return;

    if (!window.matchMedia(MOBILE_QUERY).matches) {
      setLayoutVars(null);
      return;
    }

    const headerRect = headerEl.getBoundingClientRect();
    const anchorRect = anchorEl.getBoundingClientRect();
    const computed = window.getComputedStyle(headerEl);
    const padStart = Number.parseFloat(computed.paddingInlineStart) || 0;
    const padEnd = Number.parseFloat(computed.paddingInlineEnd) || 0;
    const innerWidth = Math.max(200, headerRect.width - padStart - padEnd);
    const expandEnd = Math.max(0, headerRect.right - padEnd - anchorRect.right);

    setLayoutVars((prev) => {
      if (prev && Math.abs(prev.expandEnd - expandEnd) < 0.5 && Math.abs(prev.headerWidth - innerWidth) < 0.5) {
        return prev;
      }
      return { expandEnd, headerWidth: innerWidth };
    });
  }, [headerInnerRef]);

  useLayoutEffect(() => {
    if (!open) return;
    measureGeometry();

    const headerEl = headerInnerRef.current;
    const onResize = () => measureGeometry();
    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | undefined;
    if (headerEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measureGeometry());
      observer.observe(headerEl);
    }

    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [open, headerInnerRef, measureGeometry]);

  // Foco ao abrir / restaura foco no ícone ao fechar
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      shouldRestoreFocusRef.current = true;
      const frame = window.requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(frame);
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      setQuery('');
      setActiveIndex(0);
      if (shouldRestoreFocusRef.current) {
        const frame = window.requestAnimationFrame(() => {
          triggerRef.current?.focus({ preventScroll: true });
        });
        return () => window.cancelAnimationFrame(frame);
      }
    }
    return undefined;
  }, [open]);

  // Fecha ao clicar fora da pílula de pesquisa (inclusive em outros pontos do cabeçalho)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (anchorRef.current && target && !anchorRef.current.contains(target)) {
        shouldRestoreFocusRef.current = false;
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, onClose]);

  // Fecha automaticamente ao navegar para outra rota
  useEffect(() => {
    if (open) {
      shouldRestoreFocusRef.current = false;
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search]);

  // Rola suavemente a opção ativa para dentro da área visível durante navegação por setas
  useEffect(() => {
    if (!open || results.length === 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, results.length]);

  const handleClose = useCallback(
    (restoreFocus = true) => {
      shouldRestoreFocusRef.current = restoreFocus;
      onClose();
    },
    [onClose],
  );

  const handleSelect = useCallback(
    (to: string) => {
      shouldRestoreFocusRef.current = false;
      onClose();
      navigate(to);
    },
    [navigate, onClose],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handleClose(true);
      return;
    }

    if (e.key === 'ArrowDown') {
      if (results.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      if (results.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
      return;
    }

    if (e.key === 'Enter') {
      const target = results[activeIndex] ?? results[0];
      if (!target) return;
      e.preventDefault();
      handleSelect(target.to);
    }
  };

  const activeOptionId = open && results[activeIndex] ? `${baseId}-opt-${results[activeIndex].id}` : undefined;

  const shellStyle = layoutVars
    ? ({
        '--sb-expand-end': `${layoutVars.expandEnd.toFixed(1)}px`,
        '--sb-header-w': `${layoutVars.headerWidth.toFixed(1)}px`,
      } as React.CSSProperties)
    : undefined;

  const liveAnnouncement = !open
    ? ''
    : hasQuery
      ? results.length === 0
        ? `Nenhum resultado para ${query.trim()}`
        : `${results.length} resultado${results.length === 1 ? '' : 's'} encontrado${results.length === 1 ? '' : 's'}`
      : 'Sugestões rápidas disponíveis';

  return (
    <div ref={anchorRef} className="portal-search-anchor" data-open={open}>
      <div className="portal-search-shell" data-open={open} style={shellStyle}>
        <div className="portal-search-focus-ring" aria-hidden="true" />

        <div className="portal-search-shadow-wrap" aria-hidden="true">
          <div className="portal-search-shadow-fill" />
        </div>

        <div className="portal-search-pill-clip">
          <div className="portal-search-surface" aria-hidden="true" />

          <div className="portal-search-rim" aria-hidden="true">
            <div className="portal-search-rim-left-track">
              <div className="portal-search-rim-left" />
            </div>
            <div className="portal-search-rim-mid" />
            <div className="portal-search-rim-right" />
          </div>

          <div className="portal-search-icon-track">
            <button
              ref={triggerRef}
              type="button"
              className="portal-search-trigger"
              aria-label="Pesquisar no portal"
              title={`Pesquisar (${isMac ? '⌘' : 'Ctrl'} + K)`}
              aria-expanded={open}
              aria-controls={listboxId}
              tabIndex={open ? -1 : 0}
              onClick={() => {
                if (!open) {
                  measureGeometry();
                  onOpen();
                }
              }}
            >
              <span className="portal-search-icon-glyph">
                <Icon name="search" size={21} />
              </span>
            </button>
          </div>

          <input
            ref={inputRef}
            id={inputId}
            type="search"
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            className="portal-search-input"
            aria-label="Pesquisar páginas, eventos, produtos e ligas"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            placeholder="Pesquisar..."
            value={query}
            tabIndex={open ? 0 : -1}
            aria-hidden={!open}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />

          <div className="portal-search-tail" aria-hidden={!open} inert={!open || undefined}>
            {query.length > 0 ? (
              <button
                type="button"
                className="portal-search-action-btn"
                aria-label="Limpar busca"
                title="Limpar busca"
                tabIndex={open ? 0 : -1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                <Icon name="backspace" size={17} />
              </button>
            ) : (
              <kbd className="portal-search-kbd" aria-hidden="true">
                {isMac ? '⌘K' : 'Ctrl K'}
              </kbd>
            )}

            <button
              type="button"
              className="portal-search-action-btn"
              aria-label="Fechar pesquisa"
              title="Fechar (Esc)"
              tabIndex={open ? 0 : -1}
              onClick={() => handleClose(true)}
            >
              <Icon name="close" size={19} />
            </button>
          </div>
        </div>

        <div
          id={listboxId}
          className="portal-search-results"
          data-open={open}
          aria-hidden={!open}
          inert={!open || undefined}
        >
          <span className="visually-hidden" role="status" aria-live="polite">
            {liveAnnouncement}
          </span>

          {results.length === 0 ? (
            <div className="portal-search-empty">
              <Icon name="search_off" size={28} />
              <p>Nenhum resultado encontrado para “{query}”.</p>
            </div>
          ) : (
            <>
              <span className="portal-search-section-label">
                {hasQuery ? 'Resultados' : 'Acesso rápido'}
              </span>
              <div role="listbox" aria-label="Resultados da pesquisa">
                {results.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      id={`${baseId}-opt-${item.id}`}
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className="portal-search-option"
                      tabIndex={-1}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelect(item.to)}
                    >
                      <span className="portal-search-option-lead">
                        <Icon name={item.icon} size={20} />
                        <span className="portal-search-option-text">
                          <span className="portal-search-option-title">{item.title}</span>
                          <span className="portal-search-option-sub">{item.subtitle}</span>
                        </span>
                      </span>
                      <span className="portal-search-option-arrow" aria-hidden="true">
                        <Icon name="arrow_forward" size={17} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
