import { Link } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { PublicAtasSection } from '../components/PublicAtasSection';
import { safeExternalUrl } from '../lib/validators';

/**
 * Página pública dedicada ao catálogo de atas oficiais de reunião do CAMBLU.
 */
export function AtasPage() {
  const { publicAtas, transparencyMeta } = useAppData();

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '2rem' }}>
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <AnimatedClimateTitle tone="light" accessibleHeading="Atas de Reunião">
            ATAS DE REUNIÃO
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Consulte as atas oficiais das reuniões ordinárias, extraordinárias e assembleias do CAMBLU, com pautas
            debatidas, lista de presença e acesso ao PDF completo em padrão ABNT.
          </p>

          <div className="page-hero-actions">
            {transparencyMeta.driveMinutesUrl && (
              <a
                href={safeExternalUrl(transparencyMeta.driveMinutesUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="m3-btn m3-btn--gold btn-primary-25d"
              >
                <Icon name="folder_shared" size={19} />
                <span>Pasta do Drive</span>
              </a>
            )}
            <Link
              to="/transparencia"
              className="m3-btn m3-btn--outlined"
              style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.36)' }}
            >
              <Icon name="monitoring" size={19} />
              <span>Portal da Transparência</span>
            </Link>
          </div>
        </div>
      </div>

      <PublicAtasSection atas={publicAtas} driveMinutesUrl={transparencyMeta.driveMinutesUrl} />
    </section>
  );
}
