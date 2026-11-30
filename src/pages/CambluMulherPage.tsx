import { Navigate } from 'react-router-dom';

/**
 * Rota legada `/camblu-mulher` unificada na Central de Demandas (`/demandas?aba=mulher`).
 */
export function CambluMulherPage() {
  return <Navigate to="/demandas?aba=mulher" replace />;
}
