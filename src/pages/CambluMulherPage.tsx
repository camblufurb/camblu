import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { CAMBLU_MULHER_INFO } from '../data/institutional';

const VIOLENCE_ICONS: Record<string, string> = {
  Física: 'front_hand',
  Psicológica: 'psychology',
  Sexual: 'gpp_maybe',
  Patrimonial: 'account_balance_wallet',
  Moral: 'record_voice_over',
};

export function CambluMulherPage() {
  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '1.75rem' }}>
      <div className="m3-card eproc-mulher-hero page-hero-card">
        <div className="page-hero-inner">
          <span
            className="m3-label-large"
            style={{ color: '#f1de97', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <Icon name="shield_with_heart" size={19} />
            <span>Acolhimento, Escuta e Sigilo Absoluto</span>
          </span>
          <AnimatedClimateTitle tone="light" accessibleHeading="CAMBLU Mulher">
            CAMBLU MULHER
          </AnimatedClimateTitle>
          <p className="page-hero-desc" style={{ color: '#e6f2ec' }}>
            {CAMBLU_MULHER_INFO.intro}
          </p>
          <p style={{ margin: 0, color: '#f1de97', fontWeight: 650, maxInlineSize: '65ch' }}>
            {CAMBLU_MULHER_INFO.confidentiality}
          </p>
          <div className="page-hero-actions" style={{ flexWrap: 'wrap' }}>
            <Link to="/demandas?topico=CAMBLU+Mulher" className="m3-btn m3-btn--gold btn-primary-25d">
              <Icon name="lock" size={18} />
              <span>Enviar Relato Sigiloso / Anônimo</span>
            </Link>
            <a
              href="tel:180"
              className="m3-btn m3-btn--outlined"
              style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.36)' }}
            >
              <Icon name="call" size={18} />
              <span>Emergência — Ligue 180</span>
            </a>
          </div>
        </div>
      </div>

      <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'grid', gap: '0.2rem' }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="support" size={22} />
            <span>Canais de Atendimento e Rede de Apoio</span>
          </h2>
          <p className="text-muted" style={{ margin: 0 }}>
            Além do acompanhamento interno e sigiloso pelo portal de Demandas, você pode acionar diretamente serviços
            públicos e coletivos especializados em Blumenau.
          </p>
        </div>
        <div className="grid-two">
          {CAMBLU_MULHER_INFO.emergencyNumbers.map((item) => (
            <div
              key={item.label}
              className="m3-card m3-card--tonal"
              style={{ padding: '1.05rem', display: 'grid', gap: '0.35rem' }}
            >
              <span
                className="m3-label-small"
                style={{ color: 'var(--camblu-action-blue)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <Icon name="local_phone" size={15} />
                <span>{item.label}</span>
              </span>
              <strong>{item.value}</strong>
            </div>
          ))}
        </div>
      </div>

      <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div>
          <h2 style={{ margin: 0 }}>Tipos de Violência (Lei Maria da Penha — Lei nº 11.340)</h2>
          <p className="text-muted" style={{ margin: '0.25rem 0 0' }}>
            Informação para reconhecer situações que violam direitos humanos e exigem acolhimento, denúncia e proteção.
          </p>
        </div>
        <div className="grid-cards">
          {CAMBLU_MULHER_INFO.violenceTypes.map((v) => (
            <article
              key={v.title}
              className="m3-card m3-card--tonal"
              style={{ padding: '1.15rem', display: 'grid', gap: '0.45rem', alignContent: 'start' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span className="eproc-violence-icon" aria-hidden="true">
                  <Icon name={VIOLENCE_ICONS[v.title] || 'shield'} size={19} />
                </span>
                <h3 style={{ margin: 0 }}>Violência {v.title}</h3>
              </div>
              <p className="text-muted" style={{ margin: 0, fontSize: '0.92rem' }}>
                {v.summary}
              </p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
