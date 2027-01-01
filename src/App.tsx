import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { I18nProvider } from './i18n/i18n';
import { ToastProvider } from './components/ToastProvider';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppDataProvider } from './context/AppDataContext';
import { ShopCartProvider } from './context/ShopCartContext';
import { CartArcProvider } from './components/CartArcOverlay';
import { Layout } from './components/Layout';
import { AccountMenuButton } from './components/AccountMenuButton';
import { RouteSeoManager } from './components/RouteSeoManager';
import { ErrorBoundary } from './components/ErrorBoundary';
import { M3LoadingIndicator } from './components/M3LoadingIndicator';
import { isEnrollmentRenewalNeeded } from './lib/memberCard';
import { HomePage } from './pages/HomePage';
import { Icon } from './components/Icon';

const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const AboutSpacesPage = lazy(() => import('./pages/AboutSpacesPage').then((m) => ({ default: m.AboutSpacesPage })));
const MedfurbPage = lazy(() => import('./pages/MedfurbPage').then((m) => ({ default: m.MedfurbPage })));
const InstituicoesPage = lazy(() => import('./pages/InstituicoesPage').then((m) => ({ default: m.InstituicoesPage })));
const LigasPage = lazy(() => import('./pages/LigasPage').then((m) => ({ default: m.LigasPage })));
const GestoesPage = lazy(() => import('./pages/GestoesPage').then((m) => ({ default: m.GestoesPage })));
const ManualCalouroPage = lazy(() => import('./pages/ManualCalouroPage').then((m) => ({ default: m.ManualCalouroPage })));
const EventsPage = lazy(() => import('./pages/EventsPage').then((m) => ({ default: m.EventsPage })));
const EventDetailPage = lazy(() => import('./pages/EventDetailPage').then((m) => ({ default: m.EventDetailPage })));
const MyShopOrdersPage = lazy(() => import('./pages/MyShopOrdersPage').then((m) => ({ default: m.MyShopOrdersPage })));
const MyTicketsHistoryPage = lazy(() => import('./pages/MyTicketsHistoryPage').then((m) => ({ default: m.MyTicketsHistoryPage })));
const MyTicketsPage = lazy(() => import('./pages/MyTicketsPage').then((m) => ({ default: m.MyTicketsPage })));
const SecimedPage = lazy(() => import('./pages/SecimedPage').then((m) => ({ default: m.SecimedPage })));
const AnaisSecimedPage = lazy(() => import('./pages/AnaisSecimedPage').then((m) => ({ default: m.AnaisSecimedPage })));
const ShopPage = lazy(() => import('./pages/ShopPage').then((m) => ({ default: m.ShopPage })));
const EnergyPackPage = lazy(() => import('./pages/EnergyPackPage').then((m) => ({ default: m.EnergyPackPage })));
const ProductDetailPage = lazy(() => import('./pages/ProductDetailPage').then((m) => ({ default: m.ProductDetailPage })));
const ClubPage = lazy(() => import('./pages/ClubPage').then((m) => ({ default: m.ClubPage })));
const ClubPromotionPage = lazy(() => import('./pages/ClubPromotionPage').then((m) => ({ default: m.ClubPromotionPage })));
const MemberCardPage = lazy(() => import('./pages/MemberCardPage').then((m) => ({ default: m.MemberCardPage })));
const MemberCardValidationPage = lazy(() =>
  import('./pages/MemberCardValidationPage').then((m) => ({ default: m.MemberCardValidationPage })),
);
const TransparencyPage = lazy(() => import('./pages/TransparencyPage').then((m) => ({ default: m.TransparencyPage })));
const AtasPage = lazy(() => import('./pages/AtasPage').then((m) => ({ default: m.AtasPage })));
const CalendarPage = lazy(() => import('./pages/CalendarPage').then((m) => ({ default: m.CalendarPage })));
const EditaisPage = lazy(() => import('./pages/EditaisPage').then((m) => ({ default: m.EditaisPage })));
const DemandsPage = lazy(() => import('./pages/DemandsPage').then((m) => ({ default: m.DemandsPage })));
const OfficialDiaryPage = lazy(() => import('./pages/OfficialDiaryPage').then((m) => ({ default: m.OfficialDiaryPage })));
const CambluMulherPage = lazy(() => import('./pages/CambluMulherPage').then((m) => ({ default: m.CambluMulherPage })));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage').then((m) => ({ default: m.PrivacyPolicyPage })));
const CertificatesPage = lazy(() =>
  import('./pages/CertificatesPage').then((m) => ({ default: m.CertificatesPage })),
);
const AdminBackPage = lazy(() =>
  import('./pages/AdminBackPage').then((m) => ({ default: m.AdminBackPage })),
);

function ProfileIncompleteBanner() {
  const { profile } = useAuth();
  if (!profile) return null;

  const needsProfileCompletion = !profile.profileCompleted;
  const needsEnrollmentRenewal = !needsProfileCompletion && isEnrollmentRenewalNeeded(profile);
  if (!needsProfileCompletion && !needsEnrollmentRenewal) return null;

  return (
    <div
      role="region"
      aria-label={
        needsProfileCompletion
          ? 'Aviso de cadastro incompleto'
          : 'Aviso de renovação do resumo de matrícula'
      }
      style={{
        background: 'var(--md-sys-color-secondary-container)',
        color: 'var(--md-sys-color-on-secondary-container)',
        borderBlockEnd: '1px solid var(--md-sys-color-outline-variant)',
      }}
    >
      <div
        className="container"
        style={{
          paddingBlock: '0.6rem',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          fontSize: '0.9rem',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600 }}>
          <Icon name={needsProfileCompletion ? 'badge' : 'upload_file'} size={19} />
          {needsProfileCompletion
            ? profile.cpf && profile.cpf.replace(/\D+/g, '').length === 11
              ? 'Complete os dados restantes (WhatsApp e turma) quando quiser para compras e ingressos.'
              : 'Salve ao menos seu CPF para liberar certificados, e complete WhatsApp/turma quando quiser para compras e ingressos.'
            : 'O prazo da verificação da sua matrícula expirou neste semestre. Envie um novo resumo de matrícula (Medicina FURB) para manter o QR Code da sua carteirinha ativo.'}
        </span>
        <Link to="/perfil" className="m3-btn m3-btn--filled" style={{ minBlockSize: '36px', paddingBlock: '0.35rem' }}>
          {needsProfileCompletion ? 'Completar agora' : 'Enviar novo resumo'}
        </Link>
      </div>
    </div>
  );
}

function ScrollToTop() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (hash) {
      const target = document.getElementById(hash.slice(1));
      if (target) {
        target.scrollIntoView({ behavior: 'auto' });
        return;
      }
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname, hash]);

  return null;
}

function AppShellWithErrorBoundary() {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary key={pathname}>
      <ScrollToTop />
      <RouteSeoManager />
      <Layout userSlot={<AccountMenuButton />}>
        <ProfileIncompleteBanner />
        <Suspense
          fallback={
            <section className="page-section container">
              <div
                className="m3-card"
                aria-busy="true"
                style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}
              >
                <M3LoadingIndicator contained size="42px" decorative />
                <span>Carregando módulo...</span>
              </div>
            </section>
          }
        >
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/perfil" element={<ProfilePage />} />
            <Route path="/sobre" element={<AboutSpacesPage />} />
            <Route path="/espacos" element={<AboutSpacesPage />} />
            <Route path="/medfurb" element={<MedfurbPage />} />
            <Route path="/medfurb/instituicoes" element={<InstituicoesPage />} />
            <Route path="/instituicoes" element={<Navigate to="/medfurb/instituicoes" replace />} />
            <Route path="/ligas" element={<LigasPage />} />
            <Route path="/gestoes" element={<GestoesPage />} />
            <Route path="/manual-do-calouro" element={<ManualCalouroPage />} />
            <Route path="/eventos" element={<EventsPage />} />
            <Route path="/eventos/:slug" element={<EventDetailPage />} />
            <Route path="/meus-ingressos" element={<MyTicketsPage />} />
            <Route path="/meus-ingressos/historico" element={<MyTicketsHistoryPage />} />
            <Route path="/meus-pedidos" element={<MyShopOrdersPage />} />
            <Route path="/historico/ingressos" element={<Navigate to="/meus-ingressos/historico" replace />} />
            <Route path="/historico/lojinha" element={<Navigate to="/meus-pedidos" replace />} />
            <Route path="/certificados" element={<CertificatesPage />} />
            <Route path="/certificados/validar" element={<CertificatesPage />} />
            <Route path="/certificados/validar/:codigo" element={<CertificatesPage />} />
            <Route path="/secimed" element={<SecimedPage />} />
            <Route path="/secimed/anais-secimed" element={<AnaisSecimedPage />} />
            <Route path="/lojinha" element={<ShopPage />} />
            <Route path="/lojinha/fardo-de-energetico" element={<EnergyPackPage />} />
            <Route path="/lojinha/:slug" element={<ProductDetailPage />} />
            <Route path="/clube" element={<ClubPage />} />
            <Route path="/clube/promocao/:promoId" element={<ClubPromotionPage />} />
            <Route path="/clube/cartao" element={<MemberCardPage />} />
            <Route path="/clube/cartao/validar" element={<MemberCardValidationPage />} />
            <Route path="/clube/cartao/validar/:uid" element={<MemberCardValidationPage />} />
            <Route path="/transparencia" element={<TransparencyPage />} />
            <Route path="/atas" element={<AtasPage />} />
            <Route path="/calendario" element={<CalendarPage />} />
            <Route path="/editais" element={<EditaisPage />} />
            <Route path="/demandas" element={<DemandsPage />} />
            <Route path="/demandas/:protocolo" element={<DemandsPage />} />
            <Route path="/diario-oficial" element={<OfficialDiaryPage />} />
            <Route path="/camblu-mulher" element={<CambluMulherPage />} />
            <Route path="/privacidade" element={<PrivacyPolicyPage />} />
            <Route path="/politica-de-privacidade" element={<Navigate to="/privacidade" replace />} />
            <Route path="/back/*" element={<AdminBackPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </Layout>
    </ErrorBoundary>
  );
}

export function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <AuthProvider>
          <AppDataProvider>
            <ShopCartProvider>
              <CartArcProvider>
                <BrowserRouter>
                  <AppShellWithErrorBoundary />
                </BrowserRouter>
              </CartArcProvider>
            </ShopCartProvider>
          </AppDataProvider>
        </AuthProvider>
      </ToastProvider>
    </I18nProvider>
  );
}

export default App;
