import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { collection, deleteDoc, doc, onSnapshot, query, setDoc, where, writeBatch, type Query } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { API_BASE_URL, db, getAuthHeaders, isFirebaseConfigured } from '../lib/firebase';
import { logError, logInfo, logWarn } from '../lib/logger';
import { stripUndefinedDeep } from '../lib/objectUtils';
import { sortGestaoTermsDesc } from '../lib/gestoes';
import {
  archivePastGestoesToStorageCatalog,
  fetchPublicTransparencyBalance,
  hydrateLigasWithFallbackLogos,
  loadArchivedGestoesFromStorageCatalog,
  loadLigasFromStorageCatalog,
  saveArchivedGestaoToStorageCatalog,
  saveLigaToStorageCatalog,
} from '../lib/storageCatalog';
import { buildPublicDiaryEntry, normalizeDemand } from '../lib/demands';
import {
  clearLocalDemandsMemory,
  clearMulherUnlockToken,
  LOCAL_DEMANDS_CHANGED_EVENT,
  readLocalDemands,
} from '../lib/demandsService';
import { readEphemeralValue, removeEphemeralValue, writeEphemeralValue } from '../lib/ephemeralStore';
import {
  extractGoogleSheetId,
  fetchGoogleSheetAuditCsvs,
  mergeTransparencyEntriesForSync,
  requestGeminiTransparencyCategorization,
  requestMonthAuditWithGemini,
  syncGoogleSheetTransparency,
  type GeminiMonthAuditResult,
} from '../lib/googleSheetsTransparency';
import { ANAIS_SEED, EDITAIS_SEED, EVENTS_SEED, ORDERS_SEED, PRODUCTS_SEED } from '../data/catalogSeeds';
import { GESTOES_SEED } from '../data/gestoes';
import { LIGAS_SEED } from '../data/ligas';
import { buildDefaultClubConfig, DEFAULT_CLUB_CONFIG, normalizeClubConfig } from '../lib/clubPricing';
import { DEFAULT_ENERGY_PACK_CONFIG, normalizeEnergyPackConfig } from '../lib/energyPack';
import { TRANSPARENCY_ENTRIES_SEED, TRANSPARENCY_META_SEED } from '../data/transparencySeed';
import type {
  AnaisEdition,
  CambluEvent,
  CertificateRecord,
  ClubConfig,
  ClubPromotion,
  DemandSubmission,
  EditalItem,
  EnergyPackConfig,
  GestaoPrivateMeta,
  GestaoTerm,
  LigaAcademica,
  MeetingMinute,
  PublicDiaryEntry,
  PublicMeetingMinute,
  ShopOrder,
  ShopProduct,
  Ticket,
  TransparencyEntry,
  TransparencyMeta,
  UserProfile,
} from '../types/domain';

const STORE_KEY = 'camblu.appdata.v1';

interface AppDataState {
  events: CambluEvent[];
  tickets: Ticket[];
  certificates: CertificateRecord[];
  products: ShopProduct[];
  orders: ShopOrder[];
  transparencyEntries: TransparencyEntry[];
  transparencyMeta: TransparencyMeta;
  editais: EditalItem[];
  anais: AnaisEdition[];
  gestoes: GestaoTerm[];
  gestaoPrivateMeta: Record<string, GestaoPrivateMeta>;
  meetingMinutes: MeetingMinute[];
  publicAtas: PublicMeetingMinute[];
  ligas: LigaAcademica[];
  demands: DemandSubmission[];
  publicDiary: PublicDiaryEntry[];
  clubPromotions: ClubPromotion[];
  clubConfig: ClubConfig;
  energyPackConfig: EnergyPackConfig;
}

const DEFAULT_TICKETS: Ticket[] = [
  {
    id: 'tkt-demo-secimed',
    eventId: 'evt-xxiii-secimed',
    eventSlug: 'xxiii-secimed-2026',
    eventTitle: 'XXIII SECIMED — Semana Científica de Medicina FURB',
    lotId: 'lot-secimed-1',
    lotName: '1º Lote Acadêmicos FURB',
    ownerUid: 'demo-student-1',
    ownerName: 'Marina Souza',
    ownerCpf: '52998224725',
    ownerEmail: 'marina.demo@furb.br',
    paidCents: 5850,
    discountReason: 'Desconto Clube Raro (10%)',
    status: 'valid',
    purchasedAt: '2026-10-05T14:00:00.000Z',
    transferHistory: [],
    qrInstances: [
      {
        qrCode: 'CAMBLU-SECIMED-D1-M98224',
        definitionId: 'qr-abertura',
        label: 'Abertura & Palestras Dia 1',
        dateTime: '2026-10-19T19:00:00-03:00',
        certificateHours: 4,
        checkedInAt: '2026-10-19T19:08:00-03:00',
        checkedInBy: 'camblufurb@gmail.com',
      },
      {
        qrCode: 'CAMBLU-SECIMED-WS-M98224',
        definitionId: 'qr-workshops',
        label: 'Workshops das Ligas Acadêmicas',
        dateTime: '2026-10-21T14:00:00-03:00',
        certificateHours: 6,
        checkedInAt: null,
      },
      {
        qrCode: 'CAMBLU-SECIMED-EN-M98224',
        definitionId: 'qr-encerramento',
        label: 'Apresentações Orais & Encerramento',
        dateTime: '2026-10-23T19:00:00-03:00',
        certificateHours: 5,
        checkedInAt: null,
      },
    ],
  },
  {
    id: 'tkt-demo-coffee-lucas',
    eventId: 'evt-simposio-coffee',
    eventSlug: 'simposio-emergencias-clinicas-coffee',
    eventTitle: 'Simpósio CAMBLU de Emergências Clínicas + Coffee Break',
    lotId: 'lot-simp-1',
    lotName: 'Lote Único (Inclui Coffee)',
    ownerUid: 'demo-student-2',
    ownerName: 'Lucas Pereira',
    ownerCpf: '39053344705',
    ownerEmail: 'lucas.demo@furb.br',
    paidCents: 0,
    discountReason: 'Gratuidade Clube Lendário (100%)',
    status: 'valid',
    purchasedAt: '2026-11-08T10:30:00.000Z',
    transferHistory: [],
    qrInstances: [
      {
        qrCode: 'CAMBLU-SIMP-L39053',
        definitionId: 'qr-simp-unico',
        label: 'Credenciamento Manhã + Coffee',
        dateTime: '2026-11-28T08:30:00-03:00',
        certificateHours: 4,
        checkedInAt: null,
      },
    ],
  },
  {
    id: 'tkt-demo-simposio-marina',
    eventId: 'evt-simposio-coffee',
    eventSlug: 'simposio-emergencias-clinicas-coffee',
    eventTitle: 'Simpósio CAMBLU de Emergências Clínicas + Coffee Break',
    lotId: 'lot-simp-1',
    lotName: 'Lote Único (Inclui Coffee)',
    ownerUid: 'demo-student-1',
    ownerName: 'Marina Souza',
    ownerCpf: '52998224725',
    ownerEmail: 'marina.demo@furb.br',
    paidCents: 0,
    discountReason: 'Gratuidade Clube Raro (100%)',
    status: 'valid',
    purchasedAt: '2026-11-12T09:15:00.000Z',
    transferHistory: [],
    qrInstances: [
      {
        qrCode: 'CAMBLU-SIMP-M52998',
        definitionId: 'qr-simp-unico',
        label: 'Credenciamento Manhã + Coffee',
        dateTime: '2026-11-28T08:30:00-03:00',
        certificateHours: 4,
        checkedInAt: null,
      },
    ],
  },
];

const DEFAULT_CERTIFICATES: CertificateRecord[] = [
  {
    id: 'cert-demo-1',
    code: 'CAMBLU-2026-SECIMED-0042',
    ticketId: 'tkt-demo-secimed',
    eventId: 'evt-xxiii-secimed',
    eventTitle: 'XXIII SECIMED — Semana Científica de Medicina FURB',
    eventDateLabel: '19 a 23 de outubro de 2026 · Blumenau/SC',
    ownerUid: 'demo-student-1',
    ownerName: 'Marina Souza',
    ownerCpf: '52998224725',
    totalHours: 4,
    issuedAt: '2026-10-24T12:00:00.000Z',
  },
];

const DEFAULT_DEMO_DEMANDS: DemandSubmission[] = [
  normalizeDemand({
    id: 'dem-demo-1',
    protocolNumber: 'CAMBLU-2026-0001',
    topic: 'Demanda de turma',
    subject: 'Ajuste no cronograma de aulas práticas da Turma 63',
    status: 'aguardando_usuario',
    trackingMode: 'account',
    ownerUid: 'demo-student-1',
    senderName: 'Marina Souza',
    senderEmail: 'marina.demo@furb.br',
    turma: '63',
    anonymous: false,
    confidential: false,
    message:
      'Gostaríamos de apoio do CAMBLU junto à coordenação para revisar o conflito de horário entre o ambulatório de quinta-feira e a monitoria de Semiologia.',
    events: [
      {
        id: 'evt-demo-1-1',
        sequence: 1,
        type: 'abertura',
        authorRole: 'solicitante',
        authorLabel: 'Marina Souza',
        title: 'Autuação da Demanda',
        message:
          'Gostaríamos de apoio do CAMBLU junto à coordenação para revisar o conflito de horário entre o ambulatório de quinta-feira e a monitoria de Semiologia.',
        resultingStatus: 'recebida',
        createdAt: '2026-11-22T14:15:00.000Z',
      },
      {
        id: 'evt-demo-1-2',
        sequence: 2,
        type: 'solicitacao',
        authorRole: 'diretoria',
        authorLabel: 'Diretoria CAMBLU',
        title: 'Solicitação de grade horária e lista de assinaturas',
        message:
          'Levamos a pauta para a reunião semanal! Para formalizar o ofício ao Departamento de Medicina, por favor anexe a grade oficial do semestre e informe quantos alunos da T63 são impactados.',
        requestedItems: [
          'PDF ou print da grade horária da Turma 63',
          'Número estimado de acadêmicos impactados pelo conflito',
        ],
        dueDate: '2026-12-05',
        requestFulfilled: false,
        resultingStatus: 'aguardando_usuario',
        notifiedByEmail: true,
        createdAt: '2026-11-25T18:30:00.000Z',
      },
    ],
    pendingRequestCount: 1,
    revisionCount: 0,
    evaluation: null,
    dispatchedEmail: true,
    createdAt: '2026-11-22T14:15:00.000Z',
    updatedAt: '2026-11-25T18:30:00.000Z',
    closedAt: null,
  }),
  normalizeDemand({
    id: 'dem-demo-2',
    protocolNumber: 'CAMBLU-2026-0002',
    topic: 'Dúvida',
    subject: 'Empréstimo de jalecos e acesso à Sala de Coworking',
    status: 'finalizada',
    trackingMode: 'account',
    ownerUid: 'demo-student-1',
    senderName: 'Marina Souza',
    senderEmail: 'marina.demo@furb.br',
    turma: '63',
    anonymous: false,
    confidential: false,
    userAllowsPublic: true,
    isPublic: true,
    publicDemandText:
      'Solicitação de esclarecimento sobre o horário de funcionamento da Sala de Coworking no Edifício Cristina durante a semana de provas.',
    publicResolutionText:
      'A Sala de Coworking funciona das 7h30 às 22h de segunda a sexta-feira. Na semana de provas também disponibilizamos café e extensão de horário mediante aviso prévio no grupo de representantes.',
    publishedAt: '2026-11-11T16:20:00.000Z',
    message: 'Qual o horário de funcionamento da Sala de Coworking no Edifício Cristina durante a semana de provas?',
    events: [
      {
        id: 'evt-demo-2-1',
        sequence: 1,
        type: 'abertura',
        authorRole: 'solicitante',
        authorLabel: 'Marina Souza',
        title: 'Autuação da Demanda',
        message: 'Qual o horário de funcionamento da Sala de Coworking no Edifício Cristina durante a semana de provas?',
        resultingStatus: 'recebida',
        createdAt: '2026-11-10T10:00:00.000Z',
      },
      {
        id: 'evt-demo-2-2',
        sequence: 2,
        type: 'finalizacao',
        authorRole: 'diretoria',
        authorLabel: 'Diretoria CAMBLU',
        title: 'Despacho Final e Orientações',
        message:
          'A Sala de Coworking funciona das 7h30 às 22h de segunda a sexta-feira. Na semana de provas também disponibilizamos café e extensão de horário mediante aviso prévio no grupo de representantes.',
        resultingStatus: 'finalizada',
        notifiedByEmail: true,
        createdAt: '2026-11-11T16:20:00.000Z',
      },
    ],
    pendingRequestCount: 0,
    revisionCount: 0,
    evaluation: null,
    dispatchedEmail: true,
    createdAt: '2026-11-10T10:00:00.000Z',
    updatedAt: '2026-11-11T16:20:00.000Z',
    closedAt: '2026-11-11T16:20:00.000Z',
  }),
];

function mergeDemandsLists(a: DemandSubmission[], b: DemandSubmission[]): DemandSubmission[] {
  const byId = new Map<string, DemandSubmission>();
  for (const item of [...b, ...a]) {
    const normalized = normalizeDemand(item);
    const prev = byId.get(normalized.id);
    if (!prev || normalized.updatedAt >= prev.updatedAt) {
      byId.set(normalized.id, normalized);
    }
  }
  return Array.from(byId.values()).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

const EMPTY_LIVE_META: TransparencyMeta = {
  driveMinutesUrl: '',
  currentBalanceCents: 0,
  projectedBalanceCents: 0,
  investedBalanceCents: 0,
  savedCategories: [],
  updatedAt: new Date(0).toISOString(),
};

const DEFAULT_DEMO_GESTAO_PRIVATE_META: Record<string, GestaoPrivateMeta> = {
  'gestao-2026': {
    id: 'gestao-2026',
    gestaoId: 'gestao-2026',
    hoursPerMeeting: 2,
    countJustifiedHours: false,
    minAttendancePercent: 75,
    membersMeta: {
      'g26-1': { memberId: 'g26-1', email: 'camblufurb@gmail.com', updatedAt: '2026-11-01T12:00:00.000Z' },
      'g26-12': { memberId: 'g26-12', email: 'marina.demo@furb.br', updatedAt: '2026-11-01T12:00:00.000Z' },
    },
    updatedAt: '2026-11-01T12:00:00.000Z',
  },
};

const EMPTY_LIVE_STATE: AppDataState = {
  events: [],
  tickets: [],
  certificates: [],
  products: [],
  orders: [],
  transparencyEntries: [],
  transparencyMeta: EMPTY_LIVE_META,
  editais: [],
  anais: [],
  gestoes: GESTOES_SEED,
  gestaoPrivateMeta: {},
  meetingMinutes: [],
  publicAtas: [],
  ligas: hydrateLigasWithFallbackLogos(LIGAS_SEED),
  demands: [],
  publicDiary: [],
  clubPromotions: [],
  clubConfig: DEFAULT_CLUB_CONFIG,
  energyPackConfig: DEFAULT_ENERGY_PACK_CONFIG,
};

const INITIAL_STATE: AppDataState = {
  events: EVENTS_SEED,
  tickets: DEFAULT_TICKETS,
  certificates: DEFAULT_CERTIFICATES,
  products: PRODUCTS_SEED,
  orders: ORDERS_SEED,
  transparencyEntries: TRANSPARENCY_ENTRIES_SEED,
  transparencyMeta: TRANSPARENCY_META_SEED,
  editais: EDITAIS_SEED,
  anais: ANAIS_SEED,
  gestoes: GESTOES_SEED,
  gestaoPrivateMeta: DEFAULT_DEMO_GESTAO_PRIVATE_META,
  meetingMinutes: [],
  publicAtas: [],
  ligas: LIGAS_SEED,
  demands: DEFAULT_DEMO_DEMANDS,
  publicDiary: [],
  clubPromotions: [],
  clubConfig: DEFAULT_CLUB_CONFIG,
  energyPackConfig: DEFAULT_ENERGY_PACK_CONFIG,
};

interface AppDataContextValue extends AppDataState {
  adminMembers: UserProfile[];
  myDemands: DemandSubmission[];
  saveEvent: (event: CambluEvent) => Promise<void>;
  deleteEvent: (eventId: string) => Promise<void>;
  addTicket: (ticket: Ticket) => Promise<void>;
  updateTicket: (ticket: Ticket) => Promise<void>;
  upsertCertificate: (cert: CertificateRecord) => Promise<void>;
  saveProduct: (product: ShopProduct) => Promise<void>;
  addOrder: (order: ShopOrder) => Promise<void>;
  updateOrder: (order: ShopOrder) => Promise<void>;
  addTransparencyEntry: (entry: TransparencyEntry) => Promise<void>;
  deleteTransparencyEntry: (entryId: string) => Promise<void>;
  updateTransparencyMeta: (meta: TransparencyMeta) => Promise<void>;
  syncTransparencySheet: (customUrl?: string) => Promise<{
    count: number;
    categoriesCount: number;
    usedAi: boolean;
    warning?: string;
  }>;
  categorizeTransparencyWithGemini: () => Promise<{ count: number; categories: string[]; model: string }>;
  saveManualTransparencyCategories: (updates: Array<{ id: string; category: string }>) => Promise<void>;
  auditTransparencyMonth: (monthSheet: string) => Promise<GeminiMonthAuditResult>;
  applyTransparencyMonthFix: (
    monthSheet: string,
    proposedEntries: Array<{
      id: string;
      sheet: string;
      date: string;
      type: TransparencyEntry['type'];
      category: string;
      description: string;
      amountCents: number;
    }>,
  ) => Promise<TransparencyEntry[]>;
  saveEdital: (edital: EditalItem) => Promise<void>;
  deleteEdital: (id: string) => Promise<void>;
  saveAnais: (anais: AnaisEdition) => Promise<void>;
  saveGestao: (gestao: GestaoTerm) => Promise<void>;
  archivePastGestoes: () => Promise<{ keptInFirestoreId: string | null; archivedIds: string[] }>;
  saveGestaoPrivateMeta: (meta: GestaoPrivateMeta) => Promise<void>;
  saveMeetingMinute: (minute: MeetingMinute) => Promise<void>;
  publishMeetingMinute: (minute: MeetingMinute, publicAta: PublicMeetingMinute) => Promise<void>;
  deleteMeetingMinute: (minuteId: string) => Promise<void>;
  saveLiga: (liga: LigaAcademica) => Promise<void>;
  addDemand: (demand: DemandSubmission) => Promise<void>;
  upsertDemandLocal: (demand: DemandSubmission) => void;
  saveClubPromotion: (promo: ClubPromotion) => Promise<void>;
  deleteClubPromotion: (id: string) => Promise<void>;
  saveClubConfig: (config: ClubConfig) => Promise<void>;
  resetClubConfig: () => Promise<void>;
  saveEnergyPackConfig: (config: EnergyPackConfig) => Promise<void>;
  resetDemoData: () => void;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

function loadState(): AppDataState {
  if (isFirebaseConfigured) {
    return EMPTY_LIVE_STATE;
  }
  try {
    const parsed = readEphemeralValue<Partial<AppDataState>>(STORE_KEY);
    if (!parsed) return INITIAL_STATE;
    const ligas = (parsed.ligas || LIGAS_SEED).map((l) => {
      if (l.logoUrl) return l;
      const seed = LIGAS_SEED.find((s) => s.id === l.id);
      return seed ? { ...l, logoUrl: seed.logoUrl } : l;
    });
    const products = (parsed.products || PRODUCTS_SEED).map((p) => {
      const seed = PRODUCTS_SEED.find((s) => s.id === p.id);
      if (!seed) return p;
      return {
        ...seed,
        ...p,
        slug: p.slug || seed.slug,
        colors: p.colors?.length ? p.colors : seed.colors,
        details: p.details?.length ? p.details : seed.details,
        careNotes: p.careNotes || seed.careNotes,
      };
    });
    const gestoes = (parsed.gestoes || GESTOES_SEED).map((g) => {
      const seedTerm = GESTOES_SEED.find((s) => s.id === g.id);
      if (!seedTerm) return g;
      return {
        ...g,
        members: g.members.map((m) => {
          if (m.photoUrl && !m.photoUrl.startsWith('data:image/svg+xml')) return m;
          const seedMember = seedTerm.members.find((sm) => sm.id === m.id);
          return seedMember ? { ...m, photoUrl: seedMember.photoUrl } : m;
        }),
      };
    });
    const tickets = parsed.tickets
      ? [
          ...parsed.tickets,
          ...DEFAULT_TICKETS.filter((dt) => !parsed.tickets!.some((t) => t.id === dt.id)),
        ]
      : DEFAULT_TICKETS;
    const events = (parsed.events || EVENTS_SEED).map((ev) => {
      const seed = EVENTS_SEED.find((s) => s.id === ev.id);
      const resolvedPalette = ev.palette || ev.secimedPalette || seed?.palette || seed?.secimedPalette;
      return resolvedPalette && !ev.palette
        ? { ...ev, palette: resolvedPalette, ...(ev.isSecimed ? { secimedPalette: resolvedPalette } : {}) }
        : ev;
    });
    const transparencyMeta: TransparencyMeta = {
      ...TRANSPARENCY_META_SEED,
      ...(parsed.transparencyMeta || {}),
      spreadsheetUrl: parsed.transparencyMeta?.spreadsheetUrl ?? TRANSPARENCY_META_SEED.spreadsheetUrl,
    };
    const demands = Array.isArray(parsed.demands) && parsed.demands.length > 0
      ? parsed.demands.map((d) => normalizeDemand(d))
      : DEFAULT_DEMO_DEMANDS;
    const gestaoPrivateMeta = parsed.gestaoPrivateMeta || DEFAULT_DEMO_GESTAO_PRIVATE_META;
    const meetingMinutes = Array.isArray(parsed.meetingMinutes) ? parsed.meetingMinutes : [];
    const publicAtas = Array.isArray(parsed.publicAtas) ? parsed.publicAtas : [];
    const clubConfig = normalizeClubConfig(parsed.clubConfig);
    const energyPackConfig = normalizeEnergyPackConfig(parsed.energyPackConfig);
    return {
      ...INITIAL_STATE,
      ...parsed,
      events,
      tickets,
      ligas,
      products,
      gestoes,
      gestaoPrivateMeta,
      meetingMinutes,
      publicAtas,
      transparencyMeta,
      demands,
      clubConfig,
      energyPackConfig,
    };
  } catch {
    return INITIAL_STATE;
  }
}

export function AppDataProvider({ children }: { children: React.ReactNode }) {
  const { isAdmin, allDemoUsers, profile } = useAuth();
  const [state, setState] = useState<AppDataState>(loadState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [metaLoaded, setMetaLoaded] = useState(!isFirebaseConfigured);
  const [fbAdminMembers, setFbAdminMembers] = useState<UserProfile[]>([]);
  const [localDemands, setLocalDemands] = useState<DemandSubmission[]>(() => readLocalDemands());
  const [fbMyDemands, setFbMyDemands] = useState<DemandSubmission[]>([]);
  const lastAutoSyncUrlRef = useRef<string | null>(null);
  const backgroundAiAttemptedRef = useRef(false);
  const firestoreGestoesRef = useRef<GestaoTerm[]>([]);
  const archivedGestoesRef = useRef<GestaoTerm[]>(GESTOES_SEED);
  const publicBalanceFallbackFetchedRef = useRef(false);
  const publicMetaHasBalanceRef = useRef(false);

  const mergeLiveGestoes = useCallback((firestoreDocs: GestaoTerm[], archivedDocs: GestaoTerm[]): GestaoTerm[] => {
    const byId = new Map<string, GestaoTerm>();
    for (const seed of GESTOES_SEED) {
      byId.set(seed.id, seed);
    }
    for (const arch of archivedDocs) {
      byId.set(arch.id, arch);
    }
    for (const live of firestoreDocs) {
      byId.set(live.id, live);
    }
    return sortGestaoTermsDesc(Array.from(byId.values()));
  }, []);

  useEffect(() => {
    const syncLocal = () => setLocalDemands(readLocalDemands());
    window.addEventListener(LOCAL_DEMANDS_CHANGED_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    return () => {
      window.removeEventListener(LOCAL_DEMANDS_CHANGED_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
    };
  }, []);

  const persistDoc = useCallback(async (colName: string, id: string, data: object, merge = true) => {
    if (isFirebaseConfigured && db) {
      logInfo('Firestore', `Salvando documento ${colName}/${id}`);
      try {
        await setDoc(doc(db, colName, id), stripUndefinedDeep(data), { merge });
        logInfo('Firestore', `Documento ${colName}/${id} salvo com sucesso`);
      } catch (err) {
        logError('Firestore', `AppDataContext.persistDoc(${colName}/${id})`, err, { colName, id });
        throw err;
      }
    }
  }, []);

  const syncTransparencySheet = useCallback(
    async (customUrl?: string) => {
      const targetUrl = (customUrl ?? state.transparencyMeta.spreadsheetUrl ?? '').trim();
      if (!targetUrl) {
        return { count: 0, categoriesCount: 0, usedAi: false };
      }

      const previousSpreadsheetUrl = (state.transparencyMeta.spreadsheetUrl ?? '').trim();
      const previousSpreadsheetId = previousSpreadsheetUrl ? extractGoogleSheetId(previousSpreadsheetUrl) : null;

      logInfo('Sheets', 'Iniciando sincronização da planilha de transparência', { targetUrl });
      const synced = await syncGoogleSheetTransparency(targetUrl);

      const isNewSpreadsheet = Boolean(previousSpreadsheetId && previousSpreadsheetId !== synced.spreadsheetId);
      const existingPrevUrls = state.transparencyMeta.previousSpreadsheetUrls || [];
      const nextPreviousUrls =
        isNewSpreadsheet && previousSpreadsheetUrl
          ? Array.from(new Set([...existingPrevUrls, previousSpreadsheetUrl]))
          : existingPrevUrls;
      const replaceLegacyGsEntries = !isNewSpreadsheet && existingPrevUrls.length === 0;
      const nextCurrentBalanceCents = synced.hasCurrentBalance
        ? synced.currentBalanceCents
        : state.transparencyMeta.currentBalanceCents;
      const nextProjectedBalanceCents = synced.hasProjectedBalance
        ? synced.projectedBalanceCents
        : state.transparencyMeta.projectedBalanceCents;

      let finalEntries = synced.entries;
      let aiModel: string | undefined;
      let aiCategorizedAt: string | undefined;
      let usedAi = false;
      let warning: string | undefined;

      if (isFirebaseConfigured && db && isAdmin) {
        try {
          const aiRes = await requestGeminiTransparencyCategorization(synced.entries, {
            persist: true,
            meta: {
              spreadsheetUrl: targetUrl,
              spreadsheetId: synced.spreadsheetId,
              previousSpreadsheetId: previousSpreadsheetId || undefined,
              previousSpreadsheetUrls: nextPreviousUrls.length > 0 ? nextPreviousUrls : undefined,
              lastSyncedAt: synced.lastSyncedAt,
              driveMinutesUrl: state.transparencyMeta.driveMinutesUrl,
              currentBalanceCents: nextCurrentBalanceCents,
              projectedBalanceCents: nextProjectedBalanceCents,
              replaceSyncedSheetEntries: true,
              replaceLegacyGsEntries,
            },
          });
          finalEntries = aiRes.entries;
          aiModel = aiRes.model;
          aiCategorizedAt = aiRes.categorizedAt || synced.lastSyncedAt;
          usedAi = true;
        } catch (err) {
          warning = err instanceof Error ? err.message : 'Categorização por IA indisponível no momento.';
          logWarn('Gemini', 'Categorização Gemini falhou durante sync; salvando planilha com categorias padrão', err);
        }
      }

      const mergedEntries = mergeTransparencyEntriesForSync({
        existingEntries: state.transparencyEntries,
        incomingEntries: finalEntries,
        targetSpreadsheetId: synced.spreadsheetId,
        previousSpreadsheetId,
      });
      const mergedCategories = Array.from(
        new Set(mergedEntries.map((e) => e.category).filter(Boolean)),
      ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

      const nextMeta: TransparencyMeta = {
        ...state.transparencyMeta,
        spreadsheetUrl: targetUrl,
        ...(nextPreviousUrls.length > 0 ? { previousSpreadsheetUrls: nextPreviousUrls } : {}),
        lastSyncedAt: synced.lastSyncedAt,
        currentBalanceCents: nextCurrentBalanceCents,
        projectedBalanceCents: nextProjectedBalanceCents,
        savedCategories: mergedCategories,
        aiCategorizationModel: aiModel ?? state.transparencyMeta.aiCategorizationModel,
        aiCategorizedAt: aiCategorizedAt ?? state.transparencyMeta.aiCategorizedAt,
        updatedAt: synced.lastSyncedAt,
      };

      setState((p) => ({
        ...p,
        transparencyEntries: mergedEntries,
        transparencyMeta: nextMeta,
      }));

      if (isFirebaseConfigured && db && isAdmin && !usedAi) {
        await persistDoc('transparencyMeta', 'public', {
          driveMinutesUrl: nextMeta.driveMinutesUrl,
          spreadsheetUrl: nextMeta.spreadsheetUrl,
          ...(nextPreviousUrls.length > 0 ? { previousSpreadsheetUrls: nextPreviousUrls } : {}),
          lastSyncedAt: nextMeta.lastSyncedAt,
          savedCategories: nextMeta.savedCategories,
          currentBalanceCents: nextMeta.currentBalanceCents,
        });
        await persistDoc('transparencyMeta', 'config', nextMeta);
        const entriesToPersist = isNewSpreadsheet
          ? mergedEntries.filter(
              (entry) =>
                entry.spreadsheetId === synced.spreadsheetId ||
                entry.spreadsheetId === previousSpreadsheetId,
            )
          : finalEntries;
        for (let i = 0; i < entriesToPersist.length; i += 400) {
          const batch = writeBatch(db);
          for (const entry of entriesToPersist.slice(i, i + 400)) {
            batch.set(doc(db, 'transparencyEntries', entry.id), stripUndefinedDeep(entry), { merge: true });
          }
          await batch.commit();
        }
      }

      return {
        count: finalEntries.length,
        categoriesCount: mergedCategories.length,
        usedAi,
        warning,
      };
    },
    [isAdmin, persistDoc, state.transparencyEntries, state.transparencyMeta],
  );

  const categorizeTransparencyWithGemini = useCallback(async () => {
    const aiRes = await requestGeminiTransparencyCategorization(state.transparencyEntries, {
      persist: Boolean(isFirebaseConfigured && db && isAdmin),
      meta: {
        spreadsheetUrl: state.transparencyMeta.spreadsheetUrl,
        lastSyncedAt: state.transparencyMeta.lastSyncedAt,
        driveMinutesUrl: state.transparencyMeta.driveMinutesUrl,
        currentBalanceCents: state.transparencyMeta.currentBalanceCents,
        projectedBalanceCents: state.transparencyMeta.projectedBalanceCents,
      },
    });
    const categorizedAt = aiRes.categorizedAt || new Date().toISOString();
    setState((p) => ({
      ...p,
      transparencyEntries: aiRes.entries,
      transparencyMeta: {
        ...p.transparencyMeta,
        savedCategories: aiRes.categories,
        aiCategorizationModel: aiRes.model,
        aiCategorizedAt: categorizedAt,
        updatedAt: categorizedAt,
      },
    }));
    return {
      count: aiRes.entries.length,
      categories: aiRes.categories,
      model: aiRes.model,
    };
  }, [isAdmin, state.transparencyEntries, state.transparencyMeta]);

  const saveManualTransparencyCategories = useCallback(
    async (updates: Array<{ id: string; category: string }>) => {
      if (updates.length === 0) return;
      const updateMap = new Map<string, string>();
      for (const item of updates) {
        const cleanCat = item.category.trim();
        if (cleanCat) updateMap.set(item.id, cleanCat);
      }
      if (updateMap.size === 0) return;

      const updatedEntries = state.transparencyEntries.map((entry) => {
        const nextCat = updateMap.get(entry.id);
        return nextCat ? { ...entry, category: nextCat } : entry;
      });
      const nextCategories = Array.from(
        new Set(updatedEntries.map((e) => e.category).filter(Boolean)),
      ).sort((a, b) => a.localeCompare(b, 'pt-BR'));
      const updatedAt = new Date().toISOString();

      setState((p) => ({
        ...p,
        transparencyEntries: updatedEntries,
        transparencyMeta: {
          ...p.transparencyMeta,
          savedCategories: nextCategories,
          aiCategorizedAt: p.transparencyMeta.aiCategorizedAt || updatedAt,
          updatedAt,
        },
      }));

      if (isFirebaseConfigured && db && isAdmin) {
        const modified = updatedEntries.filter((e) => updateMap.has(e.id));
        for (let i = 0; i < modified.length; i += 400) {
          const batch = writeBatch(db);
          for (const entry of modified.slice(i, i + 400)) {
            batch.set(doc(db, 'transparencyEntries', entry.id), { category: entry.category }, { merge: true });
          }
          batch.set(
            doc(db, 'transparencyMeta', 'public'),
            { savedCategories: nextCategories, updatedAt },
            { merge: true },
          );
          batch.set(
            doc(db, 'transparencyMeta', 'config'),
            { savedCategories: nextCategories, updatedAt },
            { merge: true },
          );
          await batch.commit();
        }
      }
    },
    [isAdmin, state.transparencyEntries],
  );

  // Categorização silenciosa em segundo plano via serviço de IA quando o admin possui lançamentos ainda não classificados
  useEffect(() => {
    if (!isFirebaseConfigured || !db || !isAdmin || !metaLoaded) return;
    if (backgroundAiAttemptedRef.current) return;
    if (state.transparencyEntries.length === 0) return;
    if (state.transparencyMeta.aiCategorizedAt) return;
    backgroundAiAttemptedRef.current = true;
    void categorizeTransparencyWithGemini().catch((err) => {
      logWarn('Gemini', 'Categorização automática em segundo plano não pôde ser concluída', err);
    });
  }, [
    categorizeTransparencyWithGemini,
    isAdmin,
    metaLoaded,
    state.transparencyEntries.length,
    state.transparencyMeta.aiCategorizedAt,
  ]);

  const auditTransparencyMonth = useCallback(
    async (monthSheet: string): Promise<GeminiMonthAuditResult> => {
      const sheetEntries = state.transparencyEntries.filter((e) => e.sheet === monthSheet);
      const sheetUrl = state.transparencyMeta.spreadsheetUrl?.trim() || '';
      let overviewCsv: string | undefined;
      let monthCsv: string | undefined;

      if (sheetUrl) {
        try {
          const csvs = await fetchGoogleSheetAuditCsvs(sheetUrl, monthSheet);
          overviewCsv = csvs.overviewCsv;
          monthCsv = csvs.monthCsv;
        } catch (err) {
          logWarn('Sheets', 'Não foi possível ler CSVs no cliente para auditoria; tentando no backend', err);
        }
      }

      return requestMonthAuditWithGemini({
        monthSheet,
        entries: sheetEntries,
        spreadsheetUrl: sheetUrl || undefined,
        overviewCsv,
        monthCsv,
      });
    },
    [state.transparencyEntries, state.transparencyMeta.spreadsheetUrl],
  );

  const applyTransparencyMonthFix = useCallback(
    async (
      monthSheet: string,
      proposedEntries: Array<{
        id: string;
        sheet: string;
        date: string;
        type: TransparencyEntry['type'];
        category: string;
        description: string;
        amountCents: number;
      }>,
    ): Promise<TransparencyEntry[]> => {
      const normalizedMonthEntries: TransparencyEntry[] = proposedEntries.map((item) => ({
        id: item.id,
        sheet: monthSheet,
        year: Number.parseInt(item.date.slice(0, 4), 10) || new Date().getFullYear(),
        date: item.date,
        type: item.type,
        category: item.category,
        description: item.description,
        amountCents: Math.abs(Math.round(item.amountCents)),
        createdAt: `${item.date}T12:00:00.000Z`,
      }));

      const prevMonthIds = new Set(
        state.transparencyEntries.filter((e) => e.sheet === monthSheet).map((e) => e.id),
      );
      const nextMonthIds = new Set(normalizedMonthEntries.map((e) => e.id));
      const updatedAll = [
        ...state.transparencyEntries.filter((e) => e.sheet !== monthSheet),
        ...normalizedMonthEntries,
      ];
      const nextCategories = Array.from(
        new Set(updatedAll.map((e) => e.category).filter(Boolean)),
      ).sort((a, b) => a.localeCompare(b, 'pt-BR'));
      const updatedAt = new Date().toISOString();

      setState((p) => ({
        ...p,
        transparencyEntries: updatedAll,
        transparencyMeta: {
          ...p.transparencyMeta,
          savedCategories: nextCategories,
          updatedAt,
        },
      }));

      if (isFirebaseConfigured && db && isAdmin) {
        const firestoreRef = db;
        const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
        prevMonthIds.forEach((oldId) => {
          if (!nextMonthIds.has(oldId)) {
            ops.push((batch) => batch.delete(doc(firestoreRef, 'transparencyEntries', oldId)));
          }
        });
        normalizedMonthEntries.forEach((entry) => {
          ops.push((batch) =>
            batch.set(doc(firestoreRef, 'transparencyEntries', entry.id), stripUndefinedDeep(entry), { merge: true }),
          );
        });
        ops.push((batch) =>
          batch.set(
            doc(firestoreRef, 'transparencyMeta', 'public'),
            { savedCategories: nextCategories, updatedAt },
            { merge: true },
          ),
        );
        ops.push((batch) =>
          batch.set(
            doc(firestoreRef, 'transparencyMeta', 'config'),
            { savedCategories: nextCategories, updatedAt },
            { merge: true },
          ),
        );
        for (let i = 0; i < ops.length; i += 400) {
          const batch = writeBatch(firestoreRef);
          for (const applyOp of ops.slice(i, i + 400)) {
            applyOp(batch);
          }
          await batch.commit();
        }
      }

      return normalizedMonthEntries;
    },
    [isAdmin, state.transparencyEntries],
  );

  useEffect(() => {
    if (isFirebaseConfigured && db) return;
    const url = state.transparencyMeta.spreadsheetUrl?.trim();
    if (!url || lastAutoSyncUrlRef.current === url) return;
    lastAutoSyncUrlRef.current = url;
    void syncTransparencySheet(url).catch((err) => {
      logWarn('Sheets', 'Sincronização automática da planilha falhou; mantendo dados em cache demo', err);
    });
  }, [state.transparencyMeta.spreadsheetUrl, syncTransparencySheet]);

  useEffect(() => {
    if (!isFirebaseConfigured || !db) {
      writeEphemeralValue(STORE_KEY, state);
    }
  }, [state]);

  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    logInfo('Firestore', 'Assinando coleções públicas em tempo real');
    const unsubs: (() => void)[] = [];
    const bindQuery = <K extends keyof AppDataState>(q: Query, key: K) => {
      const unsub = onSnapshot(
        q,
        (snap) => {
          logInfo('Firestore', `Snapshot "${String(key)}" recebido`, { size: snap.size, empty: snap.empty });
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          setState((prev) => ({ ...prev, [key]: list as AppDataState[K] }));
        },
        (err) => {
          logError('Firestore', `AppDataContext.onSnapshot(${String(key)})`, err, { key: String(key) });
        },
      );
      unsubs.push(unsub);
    };

    bindQuery(collection(db, 'editais'), 'editais');
    bindQuery(collection(db, 'anais'), 'anais');
    bindQuery(collection(db, 'transparencyEntries'), 'transparencyEntries');
    bindQuery(collection(db, 'clubPromotions'), 'clubPromotions');

    let catalogCancelled = false;
    void loadLigasFromStorageCatalog().then((loadedLigas) => {
      if (catalogCancelled) return;
      logInfo('StorageCatalog', 'Catálogo de ligas carregado do Firebase Storage', { count: loadedLigas.length });
      setState((prev) => ({ ...prev, ligas: loadedLigas }));
    });

    void loadArchivedGestoesFromStorageCatalog().then((archived) => {
      if (catalogCancelled) return;
      archivedGestoesRef.current = archived;
      const merged = mergeLiveGestoes(firestoreGestoesRef.current, archived);
      logInfo('StorageCatalog', 'Acervo de gestões passadas carregado do Firebase Storage', {
        archivedCount: archived.length,
        mergedCount: merged.length,
      });
      setState((prev) => ({ ...prev, gestoes: merged }));
    });

    const unsubGestoes = onSnapshot(
      collection(db, 'gestoes'),
      (snap) => {
        const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as GestaoTerm);
        firestoreGestoesRef.current = docs;
        const merged = mergeLiveGestoes(docs, archivedGestoesRef.current);
        logInfo('Firestore', 'Snapshot "gestoes" (gestão ativa) mesclado com acervo do Storage', {
          firestoreCount: docs.length,
          archivedCount: archivedGestoesRef.current.length,
          mergedCount: merged.length,
        });
        setState((prev) => ({ ...prev, gestoes: merged }));
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(gestoes)', err);
      },
    );
    unsubs.push(unsubGestoes);

    const unsubPublicMeta = onSnapshot(
      doc(db, 'transparencyMeta', 'public'),
      (snap) => {
        const d = snap.exists() ? (snap.data() as Partial<TransparencyMeta>) : {};
        const hasPublicBalance = typeof d.currentBalanceCents === 'number' && Number.isFinite(d.currentBalanceCents);
        publicMetaHasBalanceRef.current = hasPublicBalance;

        if (snap.exists()) {
          logInfo('Firestore', 'Documento transparencyMeta/public carregado', { hasPublicBalance });
          setState((prev) => ({
            ...prev,
            transparencyMeta: {
              ...prev.transparencyMeta,
              driveMinutesUrl: d.driveMinutesUrl ?? prev.transparencyMeta.driveMinutesUrl,
              spreadsheetUrl: d.spreadsheetUrl ?? prev.transparencyMeta.spreadsheetUrl,
              previousSpreadsheetUrls: d.previousSpreadsheetUrls ?? prev.transparencyMeta.previousSpreadsheetUrls,
              lastSyncedAt: d.lastSyncedAt ?? prev.transparencyMeta.lastSyncedAt,
              savedCategories: d.savedCategories ?? prev.transparencyMeta.savedCategories,
              currentBalanceCents: hasPublicBalance
                ? Math.round(d.currentBalanceCents!)
                : prev.transparencyMeta.currentBalanceCents,
              aiCategorizationModel: d.aiCategorizationModel ?? prev.transparencyMeta.aiCategorizationModel,
              aiCategorizedAt: d.aiCategorizedAt ?? prev.transparencyMeta.aiCategorizedAt,
            },
          }));
        }

        if (!hasPublicBalance && !publicBalanceFallbackFetchedRef.current) {
          publicBalanceFallbackFetchedRef.current = true;
          void fetchPublicTransparencyBalance().then((balanceCents) => {
            if (catalogCancelled || typeof balanceCents !== 'number') return;
            setState((prev) => ({
              ...prev,
              transparencyMeta: {
                ...prev.transparencyMeta,
                currentBalanceCents: balanceCents,
              },
            }));
          });
        }
        setMetaLoaded(true);
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(transparencyMeta/public)', err);
        setMetaLoaded(true);
      },
    );
    unsubs.push(unsubPublicMeta);

    const unsubPublicDiary = onSnapshot(
      collection(db, 'publicDiary'),
      (snap) => {
        logInfo('Firestore', 'Snapshot "publicDiary" recebido', { size: snap.size });
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<PublicDiaryEntry, 'id'>) }))
          .sort((a, b) => (b.publishedAt || b.updatedAt).localeCompare(a.publishedAt || a.updatedAt));
        setState((prev) => ({ ...prev, publicDiary: list }));
      },
      (err) => {
        logWarn('Firestore', 'Assinatura de publicDiary aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubPublicDiary);

    const unsubPublicAtas = onSnapshot(
      collection(db, 'publicAtas'),
      (snap) => {
        logInfo('Firestore', 'Snapshot "publicAtas" recebido', { size: snap.size });
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<PublicMeetingMinute, 'id'>) }))
          .sort((a, b) => {
            const byDate = (b.meetingDate || '').localeCompare(a.meetingDate || '');
            if (byDate !== 0) return byDate;
            return (b.ataNumber || 0) - (a.ataNumber || 0);
          });
        setState((prev) => ({ ...prev, publicAtas: list }));
      },
      (err) => {
        logWarn('Firestore', 'Assinatura de publicAtas aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubPublicAtas);

    const unsubClubConfig = onSnapshot(
      doc(db, 'clubConfig', 'plans'),
      (snap) => {
        if (snap.exists()) {
          logInfo('Firestore', 'Documento clubConfig/plans carregado');
          setState((prev) => ({
            ...prev,
            clubConfig: normalizeClubConfig(snap.data() as Partial<ClubConfig>),
          }));
        } else {
          setState((prev) => ({
            ...prev,
            clubConfig: DEFAULT_CLUB_CONFIG,
          }));
        }
      },
      (err) => {
        logWarn('Firestore', 'Assinatura de clubConfig/plans aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubClubConfig);

    const unsubEnergyPack = onSnapshot(
      doc(db, 'energyPackConfig', 'main'),
      (snap) => {
        if (snap.exists()) {
          logInfo('Firestore', 'Documento energyPackConfig/main carregado');
          setState((prev) => ({
            ...prev,
            energyPackConfig: normalizeEnergyPackConfig(snap.data() as Partial<EnergyPackConfig>),
          }));
        } else {
          setState((prev) => ({
            ...prev,
            energyPackConfig: DEFAULT_ENERGY_PACK_CONFIG,
          }));
        }
      },
      (err) => {
        logWarn('Firestore', 'Assinatura de energyPackConfig/main aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubEnergyPack);

    return () => {
      catalogCancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [mergeLiveGestoes]);

  // Assina apenas eventos publicados e produtos ativos quando NÃO autenticado como admin,
  // evitando disputa entre listeners públicos filtrados e listeners administrativos completos.
  useEffect(() => {
    if (!isFirebaseConfigured || !db || isAdmin) return;
    const unsubs: (() => void)[] = [];
    const bindPublicFiltered = <K extends 'events' | 'products'>(q: Query, key: K) => {
      const unsub = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          setState((prev) => ({ ...prev, [key]: list as AppDataState[K] }));
        },
        (err) => {
          logError('Firestore', `AppDataContext.bindPublicFiltered(${key})`, err);
        },
      );
      unsubs.push(unsub);
    };
    bindPublicFiltered(query(collection(db, 'events'), where('published', '==', true)), 'events');
    bindPublicFiltered(query(collection(db, 'products'), where('active', '==', true)), 'products');
    return () => unsubs.forEach((u) => u());
  }, [isAdmin]);

  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    if (!isAdmin) {
      setFbAdminMembers([]);
      clearMulherUnlockToken();
      try {
        sessionStorage.removeItem('camblu.eproc.mulherUnlocked');
      } catch {
        // Ignora erros de armazenamento
      }
      setState((prev) => ({
        ...prev,
        demands: [],
        meetingMinutes: [],
        gestaoPrivateMeta: {},
        transparencyMeta: {
          ...prev.transparencyMeta,
          projectedBalanceCents: 0,
        },
      }));
      return;
    }
    logInfo('Firestore', 'Assinando coleções administrativas em tempo real (/back)');
    const unsubs: (() => void)[] = [];
    const bindAdminCol = <K extends keyof AppDataState>(colName: string, key: K) => {
      const unsub = onSnapshot(
        collection(db!, colName),
        (snap) => {
          logInfo('Firestore', `Snapshot admin "${colName}" recebido`, { size: snap.size });
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          setState((prev) => ({ ...prev, [key]: list as AppDataState[K] }));
        },
        (err) => {
          logError('Firestore', `AppDataContext.bindAdminCol(${colName})`, err, { colName });
        },
      );
      unsubs.push(unsub);
    };

    bindAdminCol('events', 'events');
    bindAdminCol('products', 'products');
    bindAdminCol('tickets', 'tickets');
    bindAdminCol('certificates', 'certificates');
    bindAdminCol('orders', 'orders');

    const unsubMeetingMinutes = onSnapshot(
      collection(db, 'meetingMinutes'),
      (snap) => {
        logInfo('Firestore', 'Snapshot admin "meetingMinutes" recebido', { size: snap.size });
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<MeetingMinute, 'id'>) }))
          .sort((a, b) => {
            const byDate = (b.meetingDate || '').localeCompare(a.meetingDate || '');
            if (byDate !== 0) return byDate;
            return (b.ataNumber || 0) - (a.ataNumber || 0);
          });
        setState((prev) => ({ ...prev, meetingMinutes: list }));
      },
      (err) => {
        logWarn('Firestore', 'Assinatura admin de meetingMinutes aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubMeetingMinutes);

    const unsubGestaoPrivateMeta = onSnapshot(
      collection(db, 'gestaoPrivateMeta'),
      (snap) => {
        logInfo('Firestore', 'Snapshot admin "gestaoPrivateMeta" recebido', { size: snap.size });
        const nextMap: Record<string, GestaoPrivateMeta> = {};
        for (const d of snap.docs) {
          nextMap[d.id] = { id: d.id, ...(d.data() as Omit<GestaoPrivateMeta, 'id'>) };
        }
        setState((prev) => ({ ...prev, gestaoPrivateMeta: nextMap }));
      },
      (err) => {
        logWarn('Firestore', 'Assinatura admin de gestaoPrivateMeta aguardando deploy das regras', err);
      },
    );
    unsubs.push(unsubGestaoPrivateMeta);

    const unsubAdminDemands = onSnapshot(
      collection(db, 'demands'),
      (snap) => {
        logInfo('Firestore', 'Snapshot admin "demands" recebido', { size: snap.size });
        const list = snap.docs
          .map((d) => normalizeDemand({ id: d.id, ...(d.data() as Partial<DemandSubmission>) }))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setState((prev) => ({ ...prev, demands: list }));
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(demands admin)', err);
      },
    );
    unsubs.push(unsubAdminDemands);

    const unsubMeta = onSnapshot(
      doc(db, 'transparencyMeta', 'config'),
      (snap) => {
        if (snap.exists()) {
          logInfo('Firestore', 'Documento transparencyMeta/config carregado');
          const cfg = snap.data() as Partial<TransparencyMeta>;
          setState((prev) => ({
            ...prev,
            transparencyMeta: { ...prev.transparencyMeta, ...cfg },
          }));
          if (
            typeof cfg.currentBalanceCents === 'number' &&
            Number.isFinite(cfg.currentBalanceCents) &&
            !publicMetaHasBalanceRef.current
          ) {
            publicMetaHasBalanceRef.current = true;
            void persistDoc('transparencyMeta', 'public', {
              currentBalanceCents: Math.round(cfg.currentBalanceCents),
            });
          }
        }
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(transparencyMeta/config)', err);
      },
    );
    unsubs.push(unsubMeta);

    const unsubUsers = onSnapshot(
      collection(db, 'users'),
      (snap) => {
        logInfo('Firestore', 'Snapshot admin "users" recebido', { size: snap.size });
        setFbAdminMembers(snap.docs.map((d) => ({ uid: d.id, ...d.data() }) as UserProfile));
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(users admin)', err);
      },
    );
    unsubs.push(unsubUsers);

    return () => {
      setFbAdminMembers([]);
      unsubs.forEach((u) => u());
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;
    if (!profile?.uid) {
      setState((prev) => ({ ...prev, tickets: [], certificates: [], orders: [] }));
      setFbMyDemands([]);
      return;
    }
    if (isAdmin) return;
    logInfo('Firestore', 'Assinando coleções do estudante autenticado', { uid: profile.uid });
    const unsubs: (() => void)[] = [];
    const bindUserQuery = <K extends keyof AppDataState>(q: Query, key: K) => {
      const unsub = onSnapshot(
        q,
        (snap) => {
          logInfo('Firestore', `Snapshot usuário "${String(key)}" recebido`, { size: snap.size });
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          setState((prev) => ({ ...prev, [key]: list as AppDataState[K] }));
        },
        (err) => {
          logError('Firestore', `AppDataContext.bindUserQuery(${String(key)})`, err, {
            key: String(key),
            uid: profile.uid,
          });
        },
      );
      unsubs.push(unsub);
    };

    bindUserQuery(query(collection(db, 'tickets'), where('ownerUid', '==', profile.uid)), 'tickets');
    bindUserQuery(query(collection(db, 'orders'), where('buyerUid', '==', profile.uid)), 'orders');

    let certsByUid: CertificateRecord[] = [];
    let certsByEmail: CertificateRecord[] = [];
    const syncMergedCerts = () => {
      const mergedMap = new Map<string, CertificateRecord>();
      for (const item of [...certsByEmail, ...certsByUid]) {
        mergedMap.set(item.id, item);
      }
      const list = Array.from(mergedMap.values()).sort((a, b) =>
        (b.issuedAt || '').localeCompare(a.issuedAt || ''),
      );
      setState((prev) => ({ ...prev, certificates: list }));
    };

    const unsubCertsUid = onSnapshot(
      query(collection(db, 'certificates'), where('ownerUid', '==', profile.uid)),
      (snap) => {
        certsByUid = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CertificateRecord, 'id'>) }));
        syncMergedCerts();
      },
      (err) => {
        logError('Firestore', 'AppDataContext.onSnapshot(certificates by ownerUid)', err, { uid: profile.uid });
      },
    );
    unsubs.push(unsubCertsUid);

    const cleanProfileEmail = (profile.email || '').trim().toLowerCase();
    if (cleanProfileEmail) {
      const unsubCertsEmail = onSnapshot(
        query(collection(db, 'certificates'), where('ownerEmail', '==', cleanProfileEmail)),
        (snap) => {
          certsByEmail = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CertificateRecord, 'id'>) }));
          syncMergedCerts();
        },
        (err) => {
          logWarn('Firestore', 'Consulta de certificados por ownerEmail aguardando deploy das regras', err);
        },
      );
      unsubs.push(unsubCertsEmail);
    }

    // Apenas demandas simples (não unificadas) são lidas direto via Firestore;
    // processos unificados vêm exclusivamente pela API (/api/demands/mine) já com [REDACTED].
    const unsubMyDemands = onSnapshot(
      query(collection(db, 'demands'), where('ownerUid', '==', profile.uid)),
      (snap) => {
        logInfo('Firestore', 'Snapshot usuário "demands" recebido', { size: snap.size });
        const list = snap.docs
          .map((d) => normalizeDemand({ id: d.id, ...(d.data() as Partial<DemandSubmission>) }))
          .filter((d) => !d.mergedIntoId && !(d.mergedProtocols && d.mergedProtocols.length > 0))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setFbMyDemands((prev) =>
          mergeDemandsLists(
            list,
            prev.filter((item) => item.confidential || Boolean(item.mergedProtocols?.length) || item.sharedWithViewer),
          ),
        );
      },
      (err) => {
        logWarn('Firestore', 'Assinatura direta de demands do usuário aguardando deploy das novas regras', err);
      },
    );
    unsubs.push(unsubMyDemands);

    let cancelled = false;
    void (async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(`${API_BASE_URL}/demands/mine`, { method: 'GET', headers });
        if (!res.ok || cancelled) return;
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          demands?: DemandSubmission[];
        } | null;
        if (!cancelled && payload?.ok && Array.isArray(payload.demands)) {
          const normalized = payload.demands.map((d) => normalizeDemand(d));
          setFbMyDemands((prev) => mergeDemandsLists(normalized, prev));
        }
      } catch {
        // Fallback não bloqueante para o listener do Firestore
      }
    })();

      return () => {
      cancelled = true;
      setFbMyDemands([]);
      unsubs.forEach((u) => u());
    };
  }, [profile?.uid, profile?.email, isAdmin]);

  const upsertArray = <T extends { id: string }>(arr: T[], item: T): T[] => {
    const idx = arr.findIndex((x) => x.id === item.id);
    if (idx === -1) return [item, ...arr];
    const copy = [...arr];
    copy[idx] = item;
    return copy;
  };

  const mergedAllDemands = isFirebaseConfigured
    ? isAdmin
      ? mergeDemandsLists(state.demands, localDemands)
      : mergeDemandsLists(fbMyDemands, localDemands)
    : mergeDemandsLists(localDemands, state.demands);

  const myDemands = useMemo(
    () =>
      profile?.uid
        ? mergedAllDemands.filter(
            (d) =>
              !d.mergedIntoId &&
              (d.sharedWithViewer ||
                d.ownerUid === profile.uid ||
                Boolean(d.participantUids?.includes(profile.uid))),
          )
        : [],
    [mergedAllDemands, profile?.uid],
  );

  const localPublicDiary: PublicDiaryEntry[] = mergedAllDemands
    .filter((d) => d.isPublic)
    .map((d) => buildPublicDiaryEntry(d));

  const mergedPublicDiary = (() => {
    const byId = new Map<string, PublicDiaryEntry>();
    for (const item of state.publicDiary) {
      byId.set(item.id, item);
    }
    for (const localItem of localPublicDiary) {
      const prev = byId.get(localItem.id);
      if (!prev || localItem.updatedAt >= prev.updatedAt) {
        byId.set(localItem.id, localItem);
      }
    }
    return Array.from(byId.values()).sort((a, b) =>
      (b.publishedAt || b.updatedAt).localeCompare(a.publishedAt || a.updatedAt),
    );
  })();

  const upsertDemandLocal = useCallback((demand: DemandSubmission) => {
    const normalized = normalizeDemand(demand);
    setState((p) => ({
      ...p,
      demands: upsertArray(p.demands, normalized),
      publicDiary: normalized.isPublic
        ? upsertArray(p.publicDiary, buildPublicDiaryEntry(normalized))
        : p.publicDiary.filter((item) => item.id !== normalized.id),
    }));
    setFbMyDemands((prev) => {
      if (normalized.trackingMode === 'account' && normalized.ownerUid && normalized.ownerUid === profile?.uid) {
        return upsertArray(prev, normalized);
      }
      return prev;
    });
  }, [profile?.uid]);

  const saveEvent = useCallback(
    async (event: CambluEvent) => {
      setState((p) => ({ ...p, events: upsertArray(p.events, event) }));
      await persistDoc('events', event.id, event);
    },
    [persistDoc],
  );

  const deleteEvent = useCallback(
    async (eventId: string) => {
      setState((p) => ({ ...p, events: p.events.filter((e) => e.id !== eventId) }));
      if (isFirebaseConfigured && db && isAdmin) {
        await deleteDoc(doc(db, 'events', eventId));
      }
    },
    [isAdmin],
  );

  const addTicket = useCallback(
    async (ticket: Ticket) => {
      setState((p) => ({ ...p, tickets: [ticket, ...p.tickets] }));
      await persistDoc('tickets', ticket.id, ticket);
    },
    [persistDoc],
  );

  const updateTicket = useCallback(
    async (ticket: Ticket) => {
      setState((p) => ({ ...p, tickets: upsertArray(p.tickets, ticket) }));
      await persistDoc('tickets', ticket.id, ticket);
    },
    [persistDoc],
  );

  const upsertCertificate = useCallback(
    async (cert: CertificateRecord) => {
      setState((p) => ({ ...p, certificates: upsertArray(p.certificates, cert) }));
      await persistDoc('certificates', cert.id, cert);
    },
    [persistDoc],
  );

  const saveProduct = useCallback(
    async (product: ShopProduct) => {
      setState((p) => ({ ...p, products: upsertArray(p.products, product) }));
      await persistDoc('products', product.id, product);
    },
    [persistDoc],
  );

  const addOrder = useCallback(
    async (order: ShopOrder) => {
      setState((p) => {
        const products = p.products.map((prod) => {
          const orderedItems = order.items.filter((i) => i.productId === prod.id);
          if (orderedItems.length === 0) return prod;
          return {
            ...prod,
            sizes: prod.sizes.map((s) => {
              const matched = orderedItems.find((i) => i.size === s.size);
              if (!matched) return s;
              return { ...s, stock: Math.max(0, s.stock - matched.quantity) };
            }),
          };
        });
        return { ...p, orders: [order, ...p.orders], products };
      });
      await persistDoc('orders', order.id, order);
    },
    [persistDoc],
  );

  const updateOrder = useCallback(
    async (order: ShopOrder) => {
      setState((p) => ({ ...p, orders: upsertArray(p.orders, order) }));
      await persistDoc('orders', order.id, order);
    },
    [persistDoc],
  );

  const addTransparencyEntry = useCallback(
    async (entry: TransparencyEntry) => {
      const updatedAt = new Date().toISOString();
      const prevMeta = stateRef.current.transparencyMeta;
      const savedCategories = Array.from(
        new Set([...prevMeta.savedCategories, entry.category].filter(Boolean)),
      ).sort();
      const delta = entry.type === 'receita' ? entry.amountCents : entry.type === 'despesa' ? -entry.amountCents : 0;
      const nextMeta: TransparencyMeta = {
        ...prevMeta,
        currentBalanceCents: prevMeta.currentBalanceCents + delta,
        projectedBalanceCents: prevMeta.projectedBalanceCents + delta,
        savedCategories,
        updatedAt,
      };
      setState((p) => ({
        ...p,
        transparencyEntries: [entry, ...p.transparencyEntries],
        transparencyMeta: nextMeta,
      }));
      await persistDoc('transparencyEntries', entry.id, entry);
      if (isFirebaseConfigured && db && isAdmin) {
        await Promise.all([
          persistDoc('transparencyMeta', 'public', {
            currentBalanceCents: nextMeta.currentBalanceCents,
            savedCategories,
            updatedAt,
          }),
          persistDoc('transparencyMeta', 'config', {
            currentBalanceCents: nextMeta.currentBalanceCents,
            projectedBalanceCents: nextMeta.projectedBalanceCents,
            savedCategories,
            updatedAt,
          }),
        ]);
      }
    },
    [isAdmin, persistDoc],
  );

  const deleteTransparencyEntry = useCallback(
    async (entryId: string) => {
      setState((p) => ({
        ...p,
        transparencyEntries: p.transparencyEntries.filter((e) => e.id !== entryId),
      }));
      if (isFirebaseConfigured && db && isAdmin) {
        await deleteDoc(doc(db, 'transparencyEntries', entryId));
      }
    },
    [isAdmin],
  );

  const updateTransparencyMeta = useCallback(
    async (meta: TransparencyMeta) => {
      setState((p) => ({ ...p, transparencyMeta: meta }));
      await persistDoc('transparencyMeta', 'public', {
        driveMinutesUrl: meta.driveMinutesUrl,
        spreadsheetUrl: meta.spreadsheetUrl,
        lastSyncedAt: meta.lastSyncedAt,
        savedCategories: meta.savedCategories,
        currentBalanceCents: meta.currentBalanceCents,
        aiCategorizationModel: meta.aiCategorizationModel,
        aiCategorizedAt: meta.aiCategorizedAt,
      });
      await persistDoc('transparencyMeta', 'config', meta);
    },
    [persistDoc],
  );

  const saveEdital = useCallback(
    async (edital: EditalItem) => {
      setState((p) => ({ ...p, editais: upsertArray(p.editais, edital) }));
      await persistDoc('editais', edital.id, edital);
    },
    [persistDoc],
  );

  const deleteEdital = useCallback(
    async (id: string) => {
      setState((p) => ({ ...p, editais: p.editais.filter((e) => e.id !== id) }));
      if (isFirebaseConfigured && db && isAdmin) {
        await deleteDoc(doc(db, 'editais', id));
      }
    },
    [isAdmin],
  );

  const saveAnais = useCallback(
    async (anais: AnaisEdition) => {
      setState((p) => ({ ...p, anais: upsertArray(p.anais, anais) }));
      await persistDoc('anais', anais.id, anais);
    },
    [persistDoc],
  );

  const saveGestao = useCallback(
    async (gestao: GestaoTerm) => {
      const isInFirestore = firestoreGestoesRef.current.some((g) => g.id === gestao.id);
      const isArchived = archivedGestoesRef.current.some((g) => g.id === gestao.id) && !isInFirestore;

      if (isFirebaseConfigured && isArchived) {
        const updatedArchive = await saveArchivedGestaoToStorageCatalog(gestao);
        archivedGestoesRef.current = updatedArchive;
        setState((p) => ({
          ...p,
          gestoes: mergeLiveGestoes(firestoreGestoesRef.current, updatedArchive),
        }));
        return;
      }

      setState((p) => ({
        ...p,
        gestoes: sortGestaoTermsDesc(upsertArray(p.gestoes, gestao)),
      }));
      await persistDoc('gestoes', gestao.id, gestao);
    },
    [mergeLiveGestoes, persistDoc],
  );

  const archivePastGestoes = useCallback(async () => {
    if (!isFirebaseConfigured) {
      return { keptInFirestoreId: null, archivedIds: [] };
    }
    const res = await archivePastGestoesToStorageCatalog();
    archivedGestoesRef.current = res.items;
    setState((p) => ({
      ...p,
      gestoes: mergeLiveGestoes(firestoreGestoesRef.current, res.items),
    }));
    return { keptInFirestoreId: res.keptInFirestoreId, archivedIds: res.archivedIds };
  }, [mergeLiveGestoes]);

  const saveGestaoPrivateMeta = useCallback(
    async (meta: GestaoPrivateMeta) => {
      setState((p) => ({
        ...p,
        gestaoPrivateMeta: {
          ...p.gestaoPrivateMeta,
          [meta.id]: meta,
        },
      }));
      await persistDoc('gestaoPrivateMeta', meta.id, meta);
    },
    [persistDoc],
  );

  const saveMeetingMinute = useCallback(
    async (minute: MeetingMinute) => {
      setState((p) => ({
        ...p,
        meetingMinutes: upsertArray(p.meetingMinutes, minute).sort((a, b) => {
          const byDate = (b.meetingDate || '').localeCompare(a.meetingDate || '');
          if (byDate !== 0) return byDate;
          return (b.ataNumber || 0) - (a.ataNumber || 0);
        }),
      }));
      await persistDoc('meetingMinutes', minute.id, minute);
    },
    [persistDoc],
  );

  const publishMeetingMinute = useCallback(
    async (minute: MeetingMinute, publicAta: PublicMeetingMinute) => {
      setState((p) => ({
        ...p,
        meetingMinutes: upsertArray(p.meetingMinutes, minute).sort((a, b) => {
          const byDate = (b.meetingDate || '').localeCompare(a.meetingDate || '');
          if (byDate !== 0) return byDate;
          return (b.ataNumber || 0) - (a.ataNumber || 0);
        }),
        publicAtas: upsertArray(p.publicAtas, publicAta).sort((a, b) => {
          const byDate = (b.meetingDate || '').localeCompare(a.meetingDate || '');
          if (byDate !== 0) return byDate;
          return (b.ataNumber || 0) - (a.ataNumber || 0);
        }),
      }));
      await Promise.all([
        persistDoc('meetingMinutes', minute.id, minute),
        persistDoc('publicAtas', publicAta.id, publicAta),
      ]);
    },
    [persistDoc],
  );

  const deleteMeetingMinute = useCallback(
    async (minuteId: string) => {
      setState((p) => ({
        ...p,
        meetingMinutes: p.meetingMinutes.filter((m) => m.id !== minuteId),
        publicAtas: p.publicAtas.filter((a) => a.id !== minuteId),
      }));
      if (isFirebaseConfigured && db && isAdmin) {
        await Promise.all([
          deleteDoc(doc(db, 'meetingMinutes', minuteId)),
          deleteDoc(doc(db, 'publicAtas', minuteId)),
        ]);
      }
    },
    [isAdmin],
  );

  const saveLiga = useCallback(
    async (liga: LigaAcademica) => {
      if (isFirebaseConfigured) {
        const updatedList = await saveLigaToStorageCatalog(liga);
        setState((p) => ({ ...p, ligas: updatedList }));
        return;
      }
      setState((p) => ({ ...p, ligas: hydrateLigasWithFallbackLogos(upsertArray(p.ligas, liga)) }));
    },
    [],
  );

  const addDemand = useCallback(
    async (demand: DemandSubmission) => {
      const normalized = normalizeDemand(demand);
      setState((p) => ({ ...p, demands: upsertArray(p.demands, normalized) }));
      await persistDoc('demands', normalized.id, normalized);
    },
    [persistDoc],
  );

  const saveClubPromotion = useCallback(
    async (promo: ClubPromotion) => {
      setState((p) => ({ ...p, clubPromotions: upsertArray(p.clubPromotions, promo) }));
      await persistDoc('clubPromotions', promo.id, promo);
    },
    [persistDoc],
  );

  const deleteClubPromotion = useCallback(
    async (id: string) => {
      setState((p) => ({
        ...p,
        clubPromotions: p.clubPromotions.filter((item) => item.id !== id),
      }));
      if (isFirebaseConfigured && db && isAdmin) {
        await deleteDoc(doc(db, 'clubPromotions', id));
      }
    },
    [isAdmin],
  );

  const saveClubConfig = useCallback(
    async (config: ClubConfig) => {
      const normalized = normalizeClubConfig({
        ...config,
        updatedAt: new Date().toISOString(),
      });
      setState((p) => ({ ...p, clubConfig: normalized }));
      await persistDoc('clubConfig', 'plans', normalized, false);
    },
    [persistDoc],
  );

  const resetClubConfig = useCallback(async () => {
    const defaults = buildDefaultClubConfig();
    const nextConfig: ClubConfig = {
      ...defaults,
      updatedAt: new Date().toISOString(),
    };
    setState((p) => ({ ...p, clubConfig: nextConfig }));
    if (isFirebaseConfigured && db && isAdmin) {
      await persistDoc('clubConfig', 'plans', nextConfig, false);
    }
  }, [isAdmin, persistDoc]);

  const saveEnergyPackConfig = useCallback(
    async (config: EnergyPackConfig) => {
      const normalized = normalizeEnergyPackConfig({
        ...config,
        updatedAt: new Date().toISOString(),
      });
      setState((p) => ({ ...p, energyPackConfig: normalized }));
      await persistDoc('energyPackConfig', 'main', normalized, false);
    },
    [persistDoc],
  );

  const resetDemoData = useCallback(() => {
    removeEphemeralValue(STORE_KEY);
    clearLocalDemandsMemory();
    try {
      localStorage.removeItem(STORE_KEY);
      localStorage.removeItem('camblu.eproc.localDemands.v1');
      localStorage.removeItem('camblu.eproc.localCounter.v1');
    } catch {
      // Ignora caso localStorage esteja bloqueado
    }
    setLocalDemands([]);
    setState(INITIAL_STATE);
  }, []);

  const adminMembersList = isFirebaseConfigured ? fbAdminMembers : allDemoUsers;

  const value = useMemo<AppDataContextValue>(
    () => ({
      ...state,
      demands: mergedAllDemands,
      publicDiary: mergedPublicDiary,
      myDemands,
      adminMembers: adminMembersList,
      saveEvent,
      deleteEvent,
      addTicket,
      updateTicket,
      upsertCertificate,
      saveProduct,
      addOrder,
      updateOrder,
      addTransparencyEntry,
      deleteTransparencyEntry,
      updateTransparencyMeta,
      syncTransparencySheet,
      categorizeTransparencyWithGemini,
      saveManualTransparencyCategories,
      auditTransparencyMonth,
      applyTransparencyMonthFix,
      saveEdital,
      deleteEdital,
      saveAnais,
      saveGestao,
      archivePastGestoes,
      saveGestaoPrivateMeta,
      saveMeetingMinute,
      publishMeetingMinute,
      deleteMeetingMinute,
      saveLiga,
      addDemand,
      upsertDemandLocal,
      saveClubPromotion,
      deleteClubPromotion,
      saveClubConfig,
      resetClubConfig,
      saveEnergyPackConfig,
      resetDemoData,
    }),
    [
      state,
      mergedAllDemands,
      mergedPublicDiary,
      myDemands,
      adminMembersList,
      saveEvent,
      deleteEvent,
      addTicket,
      updateTicket,
      upsertCertificate,
      saveProduct,
      addOrder,
      updateOrder,
      addTransparencyEntry,
      deleteTransparencyEntry,
      updateTransparencyMeta,
      syncTransparencySheet,
      categorizeTransparencyWithGemini,
      saveManualTransparencyCategories,
      auditTransparencyMonth,
      applyTransparencyMonthFix,
      saveEdital,
      deleteEdital,
      saveAnais,
      saveGestao,
      archivePastGestoes,
      saveGestaoPrivateMeta,
      saveMeetingMinute,
      publishMeetingMinute,
      deleteMeetingMinute,
      saveLiga,
      addDemand,
      upsertDemandLocal,
      saveClubPromotion,
      deleteClubPromotion,
      saveClubConfig,
      resetClubConfig,
      saveEnergyPackConfig,
      resetDemoData,
    ],
  );

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) throw new Error('useAppData must be used inside AppDataProvider');
  return ctx;
}
