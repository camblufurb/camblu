import type { CambluEvent, LigaAcademica, ShopProduct } from '../types/domain';
import { getProductSlug } from './shopHelpers';

export interface SearchEntry {
  id: string;
  title: string;
  subtitle: string;
  to: string;
  icon: string;
  keywords: string;
}

export const STATIC_DIRECTORY: SearchEntry[] = [
  { id: 'home', title: 'Início', subtitle: 'Página principal do portal CAMBLU', to: '/', icon: 'home', keywords: 'inicio home portal' },
  { id: 'eventos', title: 'Eventos e Ingressos', subtitle: 'Simpósios, congressos e festas MEDFURB', to: '/eventos', icon: 'confirmation_number', keywords: 'eventos ingressos qr code' },
  { id: 'lojinha', title: 'Lojinha Oficial', subtitle: 'Moletons, camisetas, garrafas e acessórios', to: '/lojinha', icon: 'shopping_bag', keywords: 'lojinha loja produtos moletom camiseta' },
  { id: 'clube', title: 'Clube CAMBLU', subtitle: 'Assinatura de sócio, tiers e descontos', to: '/clube', icon: 'workspace_premium', keywords: 'clube socio desconto beneficio' },
  { id: 'medfurb', title: 'MEDFURB', subtitle: 'Curso, SAEME, infraestrutura, estágios e TCC', to: '/medfurb', icon: 'medical_services', keywords: 'medfurb saeme diretoria auxilio estagio tcc' },
  { id: 'instituicoes', title: 'Instituições Estudantis', subtitle: 'CAMBLU, DCE FURB, AAARIH e IFMSA Brazil', to: '/medfurb/instituicoes', icon: 'handshake', keywords: 'instituicoes dce aaarih ifmsa atletica' },
  { id: 'ligas', title: 'Ligas Acadêmicas', subtitle: 'Todas as ligas de Medicina da FURB', to: '/ligas', icon: 'biotech', keywords: 'ligas academicas pesquisa extensao' },
  { id: 'gestoes', title: 'Gestões', subtitle: 'Histórico das diretorias e membros do CAMBLU', to: '/gestoes', icon: 'groups', keywords: 'gestoes gestao diretoria membros' },
  { id: 'secimed', title: 'SECIMED', subtitle: 'Semana Científica de Medicina FURB', to: '/secimed', icon: 'science', keywords: 'secimed semana cientifica congresso' },
  { id: 'anais', title: 'Anais SECIMED', subtitle: 'Publicações científicas ISSN 3086-612X', to: '/secimed/anais-secimed', icon: 'menu_book', keywords: 'anais artigos issn publicacoes' },
  { id: 'calouro', title: 'Manual do Calouro', subtitle: 'Guia completo de recepção para ingressantes', to: '/manual-do-calouro', icon: 'school', keywords: 'manual calouro bixo recepcao' },
  { id: 'calendario', title: 'Calendário Acadêmico', subtitle: 'Datas oficiais de eventos e avaliações', to: '/calendario', icon: 'calendar_month', keywords: 'calendario datas agenda' },
  { id: 'editais', title: 'Editais', subtitle: 'E-PAF, E-PAATC, E-PAFLIEC e seleções', to: '/editais', icon: 'description', keywords: 'editais edital fomento auxilio' },
  { id: 'transparencia', title: 'Transparência', subtitle: 'Balancetes, receitas, despesas e mapa de calor', to: '/transparencia', icon: 'monitoring', keywords: 'transparencia financeiro balancete receitas despesas' },
  { id: 'atas', title: 'Atas de Reunião', subtitle: 'Pautas debatidas e PDFs oficiais em padrão ABNT', to: '/atas', icon: 'history_edu', keywords: 'atas reuniao pautas abnt diretoria drive' },
  { id: 'demandas', title: 'Demandas, Ouvidoria & CAMBLU Mulher', subtitle: 'Enviar demandas, acompanhar protocolos e acolhimento', to: '/demandas', icon: 'support_agent', keywords: 'demandas ajuda ouvidoria protocolo processo suporte contato' },
  { id: 'acompanhar-demandas', title: 'Acompanhar Processo', subtitle: 'Consultar protocolo com chave anônima ou pela Conta Google', to: '/demandas?aba=acompanhar', icon: 'folder_managed', keywords: 'acompanhar protocolo chave meus processos revisao avaliacao' },
  { id: 'mulher', title: 'CAMBLU Mulher — Acolhimento e Sigilo', subtitle: 'Rede de apoio, canais de emergência e relato sigiloso', to: '/camblu-mulher', icon: 'shield_with_heart', keywords: 'camblu mulher acolhimento coletivo sigilo violencia 180 savs' },
  { id: 'diario-oficial', title: 'Diário Oficial do CAMBLU', subtitle: 'Demandas públicas e resoluções anonimizadas pela gestão', to: '/diario-oficial', icon: 'newspaper', keywords: 'diario oficial publico resolucoes demandas transparencia redacted' },
  { id: 'sobre', title: 'Sobre e Espaços', subtitle: 'Sede CAMBLU, áreas de vivência e estatuto', to: '/sobre', icon: 'apartment', keywords: 'sobre espacos sede edificio cristina' },
  { id: 'meus-ingressos-hist', title: 'Histórico de Ingressos', subtitle: 'Suas compras e transferências de ingressos', to: '/meus-ingressos/historico', icon: 'history', keywords: 'historico compras ingressos transferencias' },
  { id: 'meus-pedidos', title: 'Compras na Lojinha', subtitle: 'Histórico de pedidos e entregas na Lojinha', to: '/meus-pedidos', icon: 'receipt_long', keywords: 'compras pedidos lojinha historico entregas' },
  { id: 'certificados', title: 'Certificados', subtitle: 'Emissão e validação por código único', to: '/certificados', icon: 'verified', keywords: 'certificados validar codigo' },
];

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function buildPortalSearchEntries({
  events,
  products,
  ligas,
}: {
  events: CambluEvent[];
  products: ShopProduct[];
  ligas: LigaAcademica[];
}): SearchEntry[] {
  const eventEntries: SearchEntry[] = events
    .filter((ev) => ev.published)
    .map((ev) => ({
      id: `ev-${ev.id}`,
      title: ev.title,
      subtitle: `Evento · ${ev.locationShort}`,
      to: `/eventos/${ev.slug}`,
      icon: 'event',
      keywords: `${ev.title} ${ev.locationShort} ${ev.category}`,
    }));

  const productEntries: SearchEntry[] = products
    .filter((prod) => prod.active)
    .map((prod) => ({
      id: `prod-${prod.id}`,
      title: prod.name,
      subtitle: `Lojinha · ${prod.category}`,
      to: `/lojinha/${getProductSlug(prod)}`,
      icon: 'shopping_bag',
      keywords: `${prod.name} ${prod.category} ${prod.description}`,
    }));

  const ligaEntries: SearchEntry[] = ligas.map((liga) => ({
    id: `liga-${liga.id}`,
    title: `${liga.acronym} — ${liga.name}`,
    subtitle: `Liga Acadêmica · ${liga.area}`,
    to: '/ligas',
    icon: 'biotech',
    keywords: `${liga.acronym} ${liga.name} ${liga.area}`,
  }));

  return [...STATIC_DIRECTORY, ...eventEntries, ...productEntries, ...ligaEntries];
}

export function filterPortalSearchEntries(
  entries: SearchEntry[],
  query: string,
  options: { emptyLimit?: number; maxResults?: number } = {},
): SearchEntry[] {
  const { emptyLimit = 8, maxResults = 10 } = options;
  const clean = normalizeSearchText(query);
  if (!clean) {
    return entries.slice(0, emptyLimit);
  }
  return entries
    .filter((item) => normalizeSearchText(`${item.title} ${item.subtitle} ${item.keywords}`).includes(clean))
    .slice(0, maxResults);
}
