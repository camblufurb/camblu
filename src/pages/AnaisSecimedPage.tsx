import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { ExpandingSearchBar } from '../components/ExpandingSearchBar';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import {
  AnaisBookShelfCarousel,
  type AnaisBookEntry,
} from '../components/anais/AnaisBookShelfCarousel';
import { SECIMED_INFO } from '../data/institutional';
import { safeExternalUrl } from '../lib/validators';
import {
  extractSpineColorsFromSource,
  getFallbackSpinePalette,
  isValidSpinePalette,
  resolveAnaisDisplayMeta,
} from '../lib/anaisSpine';
import type { AnaisSpinePalette } from '../types/domain';

/**
 * Exibe os anais publicados da SECIMED com estante 3D interativa (lombada dinâmica em Castoro Titling → capa),
 * lista editorial limpa sem fundo e informações editoriais; o link global do Zenodo permanece apenas no cabeçalho.
 */
export function AnaisSecimedPage() {
  const { anais } = useAppData();
  const [search, setSearch] = useState('');
  const [extractedPalettes, setExtractedPalettes] = useState<Record<string, AnaisSpinePalette>>({});

  const sorted = useMemo(() => [...anais].sort((a, b) => b.year - a.year), [anais]);

  useEffect(() => {
    let cancelled = false;

    const pending = sorted.filter(
      (ed) => ed.coverImageUrl && !isValidSpinePalette(ed.spineColors),
    );
    if (pending.length === 0) return undefined;

    pending.forEach((ed) => {
      const fallback = getFallbackSpinePalette(ed.year, ed.id);
      void extractSpineColorsFromSource(ed.coverImageUrl!, fallback).then((palette) => {
        if (cancelled) return;
        setExtractedPalettes((prev) => {
          const curr = prev[ed.id];
          if (
            curr &&
            curr.background === palette.background &&
            curr.accent === palette.accent &&
            curr.text === palette.text
          ) {
            return prev;
          }
          return { ...prev, [ed.id]: palette };
        });
      });
    });

    return () => {
      cancelled = true;
    };
  }, [sorted]);

  const entries = useMemo<AnaisBookEntry[]>(
    () =>
      sorted.map((edition) => {
        const meta = resolveAnaisDisplayMeta(edition);
        const palette = isValidSpinePalette(edition.spineColors)
          ? edition.spineColors
          : extractedPalettes[edition.id] ?? getFallbackSpinePalette(edition.year, edition.id);
        return { edition, meta, palette };
      }),
    [extractedPalettes, sorted],
  );

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      ({ edition, meta }) =>
        edition.editionTitle.toLowerCase().includes(q) ||
        edition.summary.toLowerCase().includes(q) ||
        meta.editionLabel.toLowerCase().includes(q) ||
        meta.volumeLabel.toLowerCase().includes(q) ||
        meta.yearLabel.includes(q),
    );
  }, [entries, search]);

  return (
    <section className="page-section container m3-reveal anais-page">
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <span className="m3-label-large" style={{ color: '#f1de97' }}>
            ISSN {SECIMED_INFO.issn} · Acesso Aberto CC BY-NC 4.0 · Publicação Gratuita
          </span>

          <AnimatedClimateTitle tone="light" accessibleHeading="Anais — Semana Científica de Medicina (SECIMED)">
            Anais
          </AnimatedClimateTitle>
          <div className="hero-editorial-subtitle">Semana Científica de Medicina (SECIMED)</div>
          <p className="page-hero-desc">
            Publicação científica oficial do curso de Medicina da FURB reunindo os trabalhos e resumos aprovados e
            apresentados na SECIMED, promovendo ciência aberta e intercâmbio acadêmico gratuito.
          </p>

          <div className="page-hero-actions">
            <a href={SECIMED_INFO.zenodoUrl} target="_blank" rel="noreferrer" className="m3-btn m3-btn--gold">
              <Icon name="open_in_new" size={18} />
              <span>Comunidade no Zenodo</span>
            </a>
            <Link to="/secimed" className="m3-btn m3-btn--outlined" style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.35)' }}>
              <Icon name="science" size={18} />
              <span>Sobre a SECIMED</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Estante 3D de lombadas dinâmicas → capa */}
      <AnaisBookShelfCarousel entries={entries} />

      {/* Lista editorial limpa (sem div de fundo, separada apenas por linha) */}
      <section className="anais-list-section" aria-label="Lista de edições publicadas">
        <div className="anais-list-header">
          <h2>Edições Publicadas</h2>
          <ExpandingSearchBar
            value={search}
            onChange={setSearch}
            align="end"
            maxWidth="20rem"
            placeholder="Filtrar por volume, edição ou ano..."
            ariaLabel="Filtrar anais por volume, edição ou ano"
          />
        </div>

        <ul className="anais-list">
          {filteredList.length === 0 ? (
            <li className="anais-list-empty">
              Nenhuma edição encontrada para “{search.trim()}”.
            </li>
          ) : (
            filteredList.map(({ edition, meta, palette }) => {
              const thumbStyle = {
                '--spine-bg': palette.background,
                '--spine-text': palette.text,
              } as CSSProperties;

              return (
                <li key={edition.id} className="anais-list-item">
                  <a
                    href={safeExternalUrl(edition.pdfUrl)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="anais-list-link"
                    aria-label={`${meta.volumeLabel}, ${meta.editionLabel}, ${meta.yearLabel} — Abrir PDF`}
                  >
                    <span className="anais-list-thumb" style={thumbStyle}>
                      {edition.coverImageUrl ? (
                        <img
                          src={edition.coverImageUrl}
                          alt={`Capa ${edition.editionTitle}`}
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <span className="anais-list-thumb-roman" aria-hidden="true">
                          {meta.editionRoman || meta.yearLabel}
                        </span>
                      )}
                    </span>

                    <div className="anais-list-meta">
                      <span className="anais-list-volume">{meta.volumeLabel}</span>
                      <span className="anais-list-edition">{meta.editionLabel}</span>
                      <span className="anais-list-year">{meta.yearLabel}</span>
                    </div>

                    <Icon name="open_in_new" size={18} className="anais-list-arrow" />
                  </a>
                </li>
              );
            })
          )}
        </ul>
      </section>

      {/* Corpo Editorial & Normas */}
      <div className="grid-two">
        <div className="m3-card" style={{ display: 'grid', gap: '0.75rem' }}>
          <h2>Comissão Organizadora & Corpo Editorial</h2>
          <ul style={{ margin: 0, paddingInlineStart: '1.2rem', display: 'grid', gap: '0.4rem' }}>
            {SECIMED_INFO.editorialBoard.map((b) => (
              <li key={b.role + b.name}>
                <strong>{b.role}:</strong> {b.name}
              </li>
            ))}
          </ul>
          <h3 style={{ marginBlockStart: '0.5rem' }}>
            Política Editorial & Direitos Autorais
          </h3>
          <p className="text-muted">
            Submissões de ensino, extensão e pesquisa em acesso aberto imediato sob licença{' '}
            <strong>{SECIMED_INFO.license}</strong>, sem cobrança de taxas (APCs), com direitos mantidos pelos autores.
          </p>
        </div>

        <div className="m3-card" style={{ display: 'grid', gap: '0.75rem' }}>
          <h2>Revisão Duplo-Cega por Pares (10 Critérios)</h2>
          <p className="text-muted">
            Após triagem inicial (Desk Review), cada resumo passa por dois pareceristas independentes avaliando 0 /
            0,5 / 1,0 ponto por critério:
          </p>
          <ol style={{ margin: 0, paddingInlineStart: '1.25rem', display: 'grid', gap: '0.35rem', fontSize: '0.9375rem' }}>
            {SECIMED_INFO.evaluationCriteria.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
