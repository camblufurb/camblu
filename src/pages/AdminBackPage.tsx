import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminEventShell } from '../components/admin/AdminEventShell';
import { AdminShell } from '../components/admin/AdminShell';
import { M3LoadingIndicator } from '../components/M3LoadingIndicator';

const AdminAnaisPage = lazy(() => import('./back/AdminAnaisPage').then((m) => ({ default: m.AdminAnaisPage })));
const AdminClubPage = lazy(() => import('./back/AdminClubPage').then((m) => ({ default: m.AdminClubPage })));
const AdminClubPlansPage = lazy(() => import('./back/AdminClubPlansPage').then((m) => ({ default: m.AdminClubPlansPage })));
const AdminDashboardPage = lazy(() => import('./back/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage })));
const AdminDemandsPage = lazy(() => import('./back/AdminDemandsPage').then((m) => ({ default: m.AdminDemandsPage })));
const AdminEditaisPage = lazy(() => import('./back/AdminEditaisPage').then((m) => ({ default: m.AdminEditaisPage })));
const AdminEventCertificatesPage = lazy(() =>
  import('./back/AdminEventCertificatesPage').then((m) => ({ default: m.AdminEventCertificatesPage })),
);
const AdminEventCreatePage = lazy(() =>
  import('./back/AdminEventCreatePage').then((m) => ({ default: m.AdminEventCreatePage })),
);
const AdminEventLotsPage = lazy(() => import('./back/AdminEventLotsPage').then((m) => ({ default: m.AdminEventLotsPage })));
const AdminEventOverviewPage = lazy(() =>
  import('./back/AdminEventOverviewPage').then((m) => ({ default: m.AdminEventOverviewPage })),
);
const AdminEventParticipantsPage = lazy(() =>
  import('./back/AdminEventParticipantsPage').then((m) => ({ default: m.AdminEventParticipantsPage })),
);
const AdminEventQrPage = lazy(() => import('./back/AdminEventQrPage').then((m) => ({ default: m.AdminEventQrPage })));
const AdminEventsIndexPage = lazy(() =>
  import('./back/AdminEventsIndexPage').then((m) => ({ default: m.AdminEventsIndexPage })),
);
const AdminGestoesPage = lazy(() => import('./back/AdminGestoesPage').then((m) => ({ default: m.AdminGestoesPage })));
const AdminLigasPage = lazy(() => import('./back/AdminLigasPage').then((m) => ({ default: m.AdminLigasPage })));
const AdminMinutesPage = lazy(() =>
  import('./back/AdminMinutesPage').then((m) => ({ default: m.AdminMinutesPage })),
);
const AdminQrLauncherPage = lazy(() => import('./back/AdminQrLauncherPage').then((m) => ({ default: m.AdminQrLauncherPage })));
const AdminShopDeliveriesPage = lazy(() =>
  import('./back/AdminShopDeliveriesPage').then((m) => ({ default: m.AdminShopDeliveriesPage })),
);
const AdminShopOrdersHistoryPage = lazy(() =>
  import('./back/AdminShopOrdersHistoryPage').then((m) => ({ default: m.AdminShopOrdersHistoryPage })),
);
const AdminShopOverviewPage = lazy(() =>
  import('./back/AdminShopOverviewPage').then((m) => ({ default: m.AdminShopOverviewPage })),
);
const AdminShopProductsPage = lazy(() =>
  import('./back/AdminShopProductsPage').then((m) => ({ default: m.AdminShopProductsPage })),
);
const AdminShopEnergyPackPage = lazy(() =>
  import('./back/AdminShopEnergyPackPage').then((m) => ({ default: m.AdminShopEnergyPackPage })),
);
const AdminShopStockPage = lazy(() => import('./back/AdminShopStockPage').then((m) => ({ default: m.AdminShopStockPage })));
const AdminTicketPurchasesHistoryPage = lazy(() =>
  import('./back/AdminTicketPurchasesHistoryPage').then((m) => ({ default: m.AdminTicketPurchasesHistoryPage })),
);
const AdminTransparencyFinancePage = lazy(() =>
  import('./back/AdminTransparencyFinancePage').then((m) => ({ default: m.AdminTransparencyFinancePage })),
);
const AdminTransparencyPostsPage = lazy(() =>
  import('./back/AdminTransparencyPostsPage').then((m) => ({ default: m.AdminTransparencyPostsPage })),
);

export function AdminBackPage() {
  return (
    <Suspense
      fallback={
        <div
          className="m3-card"
          aria-busy="true"
          style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}
        >
          <M3LoadingIndicator contained size="42px" decorative />
          <span>Carregando painel...</span>
        </div>
      }
    >
      <Routes>
        <Route element={<AdminShell />}>
          <Route index element={<AdminDashboardPage />} />
          <Route path="lojinha" element={<AdminShopOverviewPage />} />
          <Route path="lojinha/estoque" element={<AdminShopStockPage />} />
          <Route path="lojinha/produtos" element={<AdminShopProductsPage />} />
          <Route path="lojinha/energeticos" element={<AdminShopEnergyPackPage />} />
          <Route path="lojinha/entregas" element={<AdminShopDeliveriesPage />} />
          <Route path="lojinha/historico" element={<AdminShopOrdersHistoryPage />} />
          <Route path="clube" element={<AdminClubPage />} />
          <Route path="clube/planos" element={<AdminClubPlansPage />} />
          <Route path="eventos" element={<AdminEventsIndexPage />} />
          <Route path="eventos/novo" element={<AdminEventCreatePage />} />
          <Route path="eventos/historico" element={<AdminTicketPurchasesHistoryPage />} />
          <Route path="qr" element={<AdminQrLauncherPage />} />
          <Route path="eventos/:eventId" element={<AdminEventShell />}>
            <Route index element={<AdminEventOverviewPage />} />
            <Route path="lotes" element={<AdminEventLotsPage />} />
            <Route path="participantes" element={<AdminEventParticipantsPage />} />
            <Route path="certificados" element={<AdminEventCertificatesPage />} />
            <Route path="qr" element={<AdminEventQrPage />} />
          </Route>
          <Route path="transparencia" element={<AdminTransparencyFinancePage />} />
          <Route path="transparencia/posts" element={<AdminTransparencyPostsPage />} />
          <Route path="atas" element={<AdminMinutesPage />} />
          <Route path="gestoes" element={<AdminGestoesPage />} />
          <Route path="editais" element={<AdminEditaisPage />} />
          <Route path="anais" element={<AdminAnaisPage />} />
          <Route path="ligas" element={<AdminLigasPage />} />
          <Route path="demandas" element={<AdminDemandsPage />} />
          <Route path="diretoria" element={<Navigate to="/back/gestoes" replace />} />
          <Route path="*" element={<Navigate to="/back" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
