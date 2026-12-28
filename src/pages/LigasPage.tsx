import { useMemo, useState } from 'react';
import { useAppData } from '../context/AppDataContext';
import { LIGAS_CREATE_DRIVE_URL } from '../data/ligas';
import { ExpressiveShapeFrame } from '../components/ExpressiveShapeFrame';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { resolveLigaAccentColors } from '../lib/ligaLogoColors';
import { buildSafeInstagramUrl } from '../lib/validators';

export function LigasPage() {
  const { ligas } = useAppData();
  const [search, setSearch] = useState('');
  const [area, setArea] = useState<string>('Todas');

  const areas = ['Todas', 'Clínica', 'Cirúrgica', 'Saúde Coletiva & Mental', 'Pediatria & GO', 'Diagnóstico & Básicas'];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ligas.filter((l) => {
      const matchArea = area === 'Todas' || l.area === area;
      const matchText =
        !q ||
        l.acronym.toLowerCase().includes(q) ||
        l.name.toLowerCase().includes(q) ||
        l.instagramHandle.toLowerCase().includes(q);
      return matchArea && matchText;
    });
  }, [ligas, search, area]);

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '2rem' }}>
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <AnimatedClimateTitle tone="light">
            Ligas Acadêmicas
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            A MEDFURB conta com {ligas.length} Ligas Acadêmicas ativas aprovadas pelo DAEX. O CAMBLU organiza o
            calendário unificado e impulsiona grandes eventos por meio do edital PAF-Ligas.
          </p>
          <div className="page-hero-actions">
            <a
              href={LIGAS_CREATE_DRIVE_URL}
              target="_blank"
              rel="noreferrer"
              className="m3-btn m3-btn--gold"
            >
              <Icon name="folder_open" size={19} />
              <span>Manual: Como criar uma Liga</span>
            </a>
          </div>
        </div>
      </div>

      <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
          <div style={{ flex: '1 1 18rem' }}>
            <label htmlFor="ligas-search" className="visually-hidden">
              Buscar liga por sigla ou especialidade
            </label>
            <input
              id="ligas-search"
              type="search"
              className="m3-input"
              placeholder="Buscar por sigla (ex.: LACC, LIORTE) ou área médica..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <span className="m3-label-large text-muted">
            {filtered.length} {filtered.length === 1 ? 'liga exibida' : 'ligas exibidas'}
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }} role="group" aria-label="Filtrar por área">
          {areas.map((a) => (
            <button
              key={a}
              type="button"
              className="m3-chip"
              aria-pressed={area === a}
              onClick={() => setArea(a)}
            >
              {a}
            </button>
          ))}
        </div>
      </div>

      <div className="ligas-grid">
        {filtered.map((liga, idx) => (
          <article
            key={liga.id}
            className="m3-card m3-card--interactive m3-shape-card liga-card"
            style={{ display: 'grid', gap: '0.75rem', alignContent: 'space-between', textAlign: 'center' }}
          >
            <div style={{ display: 'grid', placeItems: 'center', gap: '0.6rem' }}>
              <ExpressiveShapeFrame
                shape={liga.shape}
                maxWidth="clamp(4.8rem, 18vw, 8rem)"
                hoverRotateDeg={idx % 2 === 0 ? 6 : -6}
                fit={liga.logoUrl ? 'logo' : 'photo'}
                accentColors={resolveLigaAccentColors(liga)}
              >
                {liga.logoUrl ? (
                  <img src={liga.logoUrl} alt={`Logo ${liga.acronym}`} loading="lazy" />
                ) : (
                  <div
                    style={{
                      inlineSize: '100%',
                      blockSize: '100%',
                      display: 'grid',
                      placeItems: 'center',
                      background:
                        idx % 3 === 0
                          ? 'linear-gradient(135deg, #0f3325, #1f6047)'
                          : idx % 3 === 1
                            ? 'linear-gradient(135deg, #166547, #278560)'
                            : 'linear-gradient(135deg, #5d4a07, #c29b22)',
                      color: '#ffffff',
                      padding: '0.5rem',
                    }}
                  >
                    <strong style={{ fontSize: '1.05rem', letterSpacing: '-0.02em' }}>{liga.acronym}</strong>
                  </div>
                )}
              </ExpressiveShapeFrame>

              <div className="liga-card__meta">
                <span className="m3-label-small text-muted liga-card__area">{liga.area}</span>
                <strong className="liga-card__acronym">{liga.acronym}</strong>
                <span className="text-muted liga-card__name">{liga.name}</span>
              </div>
            </div>

            <a
              href={buildSafeInstagramUrl(liga.instagramUrl || liga.instagramHandle)}
              target="_blank"
              rel="noopener noreferrer"
              className="m3-btn m3-btn--tonal liga-card__btn"
            >
              <Icon name="open_in_new" size={16} />
              <span>{liga.instagramHandle}</span>
            </a>
          </article>
        ))}
      </div>
    </section>
  );
}
