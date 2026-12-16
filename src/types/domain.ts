export type UserAffiliation = 'FURB' | 'externo';

export type TShirtSize = 'PP' | 'P' | 'M' | 'G' | 'GG' | 'XG' | 'XXG' | 'Baby Look P' | 'Baby Look M' | 'Baby Look G';

export type MembershipTier = 'none' | 'comum' | 'raro' | 'epico' | 'lendario';

export type MembershipCycle = 'mensal' | 'semestral';

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  photoURL?: string;
  cpf: string; // normalized 11 digits
  phone: string; // digits only with DDD
  affiliation: UserAffiliation;
  turma?: string; // digits only when affiliation === 'FURB'
  isCalouro: boolean;
  tshirtSize?: TShirtSize;
  enrollmentSummaryUrl?: string;
  enrollmentSummaryFileName?: string;
  enrollmentSummaryUploadedAt?: string;
  enrollmentVerified?: boolean;
  enrollmentVerifiedAt?: string;
  enrollmentVerifiedUntil?: string | null;
  enrollmentVerificationSemester?: string;
  enrollmentVerificationReason?: string;
  membershipTier: MembershipTier;
  membershipCycle?: MembershipCycle;
  membershipValidUntil?: string | null;
  membershipSubscribedAt?: string | null;
  membershipActive: boolean;
  role: 'student' | 'admin';
  profileCompleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventQrDefinition {
  id: string;
  label: string;
  dateTime: string; // ISO string
  certificateHours: number;
}

export interface EventLot {
  id: string;
  name: string;
  priceCents: number; // Stripe fees absorbed by CAMBLU
  totalQuantity: number;
  soldQuantity: number;
  qrCodesPerTicket: number;
  qrDefinitions: EventQrDefinition[];
  active: boolean;
}

export interface CertificateFieldPosition {
  xPercent: number; // 0..100 from left
  yPercent: number; // 0..100 from top
  fontSizePt: number;
  widthPercent?: number; // 15..95 max printable width box
  colorHex: string;
  align: 'left' | 'center' | 'right';
}

export interface CertificateTemplateConfig {
  templateImageUrl: string; // PNG exported from Canva
  templateWidthPx: number;
  templateHeightPx: number;
  fields: {
    name: CertificateFieldPosition;
    cpf: CertificateFieldPosition;
    hours: CertificateFieldPosition;
    code: CertificateFieldPosition;
    qr?: {
      xPercent: number;
      yPercent: number;
      sizePercent: number;
    };
  };
}

export interface EventPaletteConfig {
  primary: string;
  secondary1: string;
  secondary2: string;
  background: string;
}

/** Alias mantido para compatibilidade com documentos antigos da SECIMED. */
export type SecimedPaletteConfig = EventPaletteConfig;

export interface CambluEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  imageUrl: string;
  maxCapacity: number;
  mode: 'presencial' | 'virtual' | 'misto';
  locationShort: string;
  mapsUrl?: string;
  virtualAccessUrl?: string;
  virtualRevealAt?: string;
  category: 'camblu_coffee' | 'secimed' | 'academico' | 'integracao';
  isSecimed: boolean;
  hasCoffee: boolean;
  archived?: boolean;
  qrScannerHidden?: boolean;
  palette?: EventPaletteConfig;
  secimedPalette?: EventPaletteConfig;
  secimedFeaturePhotos?: Record<string, string>;
  startAt: string;
  endAt: string;
  lots: EventLot[];
  certificateTemplate?: CertificateTemplateConfig;
  published: boolean;
  createdAt: string;
}

export interface TicketQrInstance {
  qrCode: string;
  definitionId: string;
  label: string;
  dateTime: string;
  certificateHours: number;
  checkedInAt?: string | null;
  checkedInBy?: string | null;
}

export interface TicketTransferLog {
  fromUid: string;
  fromCpf: string;
  toUid: string;
  toCpf: string;
  transferredAt: string;
}

export interface Ticket {
  id: string;
  eventId: string;
  eventSlug: string;
  eventTitle: string;
  lotId: string;
  lotName: string;
  ownerUid: string;
  ownerName: string;
  ownerCpf: string;
  ownerEmail: string;
  paidCents: number;
  discountReason?: string;
  status: 'valid' | 'used' | 'cancelled';
  qrInstances: TicketQrInstance[];
  qrCodes?: string[];
  transferHistory: TicketTransferLog[];
  purchasedAt: string;
}

export interface CertificateRecord {
  id: string;
  code: string;
  ticketId: string;
  eventId: string;
  eventTitle: string;
  eventDateLabel: string;
  ownerUid: string;
  ownerName: string;
  ownerCpf: string;
  ownerEmail?: string;
  memberCargo?: string;
  certificateKind?: 'event' | 'gestao';
  meetingsPresentCount?: number;
  meetingsTotalCount?: number;
  hoursPerMeeting?: number;
  totalHours: number;
  issuedAt: string;
  templateConfig?: CertificateTemplateConfig;
}

export interface ProductSizeStock {
  size: string;
  stock: number;
}

export interface ProductColorOption {
  name: string;
  hex: string;
}

export interface ShopProductImageBlocks {
  furb_individual?: string[];
  furb_group?: string[];
  studio_gradient?: string[];
}

export type ProductExtraOptionType = 'fast_delivery' | 'other';

export interface ProductExtraOption {
  enabled: boolean;
  type: ProductExtraOptionType;
  label?: string;
  deliveryDays: number;
  priceCents: number;
}

export interface ShopProduct {
  id: string;
  slug?: string;
  name: string;
  description: string;
  priceCents: number; // Stripe fees absorbed by CAMBLU
  images: string[];
  imageBlocks?: ShopProductImageBlocks;
  aiReferenceImageUrl?: string;
  aiReferenceImageUrls?: string[];
  sizes: ProductSizeStock[];
  colors?: ProductColorOption[];
  extraOption?: ProductExtraOption;
  details?: string[];
  careNotes?: string;
  category: string;
  active: boolean;
  createdAt?: string;
}

export interface ShopOrderItem {
  productId: string;
  productName: string;
  size: string;
  colorName?: string;
  quantity: number;
  unitPriceCents: number;
  extraOptionSelected?: boolean;
  extraOptionLabel?: string;
  extraOptionDays?: number;
  extraOptionPriceCents?: number;
}

export interface ShopOrder {
  id: string;
  buyerUid: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  items: ShopOrderItem[];
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  paymentMethod: 'stripe_card' | 'stripe_pix' | 'wallet' | 'externo_pix' | 'doacao';
  paymentStatus: 'pending' | 'paid' | 'donation';
  delivered: boolean;
  deliveredAt?: string | null;
  notes?: string;
  createdAt: string;
}

export type TransparencyType = 'receita' | 'despesa' | 'ativo' | 'passivo';

export interface TransparencyEntry {
  id: string;
  sheet: string; // e.g., 'Dezembro', 'Janeiro', ..., 'Novembro', 'SECIMED'
  year: number;
  date: string; // YYYY-MM-DD
  type: TransparencyType;
  category: string; // typeable + saved suggestions
  description: string;
  amountCents: number;
  spreadsheetId?: string;
  createdAt: string;
}

export interface TransparencyMeta {
  driveMinutesUrl: string;
  spreadsheetUrl?: string;
  previousSpreadsheetUrls?: string[];
  lastSyncedAt?: string;
  currentBalanceCents: number;
  projectedBalanceCents: number;
  investedBalanceCents: number;
  savedCategories: string[];
  aiCategorizationModel?: string;
  aiCategorizedAt?: string;
  updatedAt: string;
}

export interface EditalItem {
  id: string;
  title: string;
  program: string;
  summary: string;
  status: 'aberto' | 'encerrado' | 'em_breve';
  deadline: string;
  pdfUrl: string;
  formsUrl: string;
  publishedAt: string;
}

export interface AnaisEdition {
  id: string;
  editionTitle: string; // e.g. XXIII SECIMED (2026)
  year: number;
  issn: string;
  summary: string;
  pdfUrl: string;
  coverImageUrl?: string;
  zenodoUrl?: string;
  publishedAt: string;
}

export type GestaoCargo =
  | 'Presidente'
  | 'Vice-Presidente'
  | 'Tesoureiro(a)'
  | 'Secretário(a) Geral'
  | 'Secretário(a) Adjunto(a)'
  | 'Diretoria de Comunicações Externas'
  | 'Diretoria de Assuntos Acadêmicos'
  | 'Diretoria de Políticas Científicas'
  | 'Diretoria de Patrimônio'
  | 'Diretoria de Filantropia'
  | 'Diretoria de Comunicação e Marketing'
  | 'Diretoria de Ligas Acadêmicas'
  | 'Diretoria de Eventos'
  | 'Treineiro(a)';

export type M3ShapeVariant =
  | 'circle'
  | 'squircle'
  | 'pill'
  | 'arch'
  | 'clover4'
  | 'clover8'
  | 'flower'
  | 'gem'
  | 'sunny'
  | 'very-sunny'
  | 'cookie-4'
  | 'cookie-6'
  | 'cookie-7'
  | 'cookie-9'
  | 'cookie-12'
  | 'soft-burst'
  | 'puffy'
  | 'puffy-diamond'
  | 'bun'
  | 'heart'
  | 'diamond'
  | 'slanted'
  | 'oval'
  | 'pentagon';

export interface GestaoMember {
  id: string;
  name: string;
  cargo: GestaoCargo;
  instagram?: string;
  photoUrl: string; // 1:1 cropped image or placeholder
  shape: M3ShapeVariant;
}

export interface GestaoTerm {
  id: string;
  year: number;
  chapaName: string;
  instagram?: string;
  mission?: string;
  proposals?: string[];
  members: GestaoMember[];
  createdAt?: string;
}

export interface GestaoMemberPrivateInfo {
  memberId: string;
  email?: string;
  cpf?: string;
  signatureUrl?: string;
  signatureStoragePath?: string;
  updatedAt?: string;
}

export interface GestaoPrivateMeta {
  id: string; // matches GestaoTerm.id
  gestaoId: string;
  hoursPerMeeting: number;
  countJustifiedHours?: boolean;
  minAttendancePercent?: number;
  membersMeta: Record<string, GestaoMemberPrivateInfo>;
  certificatesIssuedAt?: string | null;
  updatedAt: string;
}

export type MeetingAttendanceStatus = 'presente' | 'abonada' | 'justificado' | 'ausente';

export interface MeetingAttendanceEntry {
  memberId: string;
  name: string;
  cargo: GestaoCargo | string;
  photoUrl?: string;
  status: MeetingAttendanceStatus;
  justification?: string;
}

export type AgendaEditorTab = 'notes' | 'final';

export interface MeetingAgendaItem {
  id: string;
  order: number;
  title: string;
  notes: string;
  formattedText: string;
  activeTab: AgendaEditorTab;
  formattedAt?: string;
  sourceDemandId?: string;
  sourceProtocolNumber?: string;
}

export type MeetingMinuteType = 'ordinaria' | 'extraordinaria' | 'assembleia';

export type MeetingMinuteStatus = 'draft' | 'published';

export interface MeetingMinute {
  id: string;
  ataNumber: number;
  title: string;
  meetingType: MeetingMinuteType;
  meetingDate: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  location: string;
  gestaoId: string;
  gestaoName: string;
  gestaoYear: number;
  hoursOverride?: number | null;
  openingNotes?: string;
  closingNotes?: string;
  attendance: MeetingAttendanceEntry[];
  agendas: MeetingAgendaItem[];
  status: MeetingMinuteStatus;
  publishedAt?: string | null;
  publishedPdfUrl?: string | null;
  publishedPdfStoragePath?: string | null;
  publishedSnapshotUpdatedAt?: string | null;
  createdByEmail?: string;
  updatedByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicMeetingMinute {
  id: string;
  ataNumber: number;
  title: string;
  meetingType: MeetingMinuteType;
  meetingDate: string;
  startTime: string;
  endTime: string;
  location: string;
  gestaoId: string;
  gestaoName: string;
  gestaoYear: number;
  presentCount: number;
  justifiedCount: number;
  absentCount: number;
  attendanceSummary: Array<{
    memberId: string;
    name: string;
    cargo: string;
    status: MeetingAttendanceStatus;
  }>;
  agendaSummaries: Array<{
    order: number;
    title: string;
    finalText: string;
  }>;
  pdfUrl?: string | null;
  publishedAt: string;
  updatedAt: string;
}

export interface LigaAcademica {
  id: string;
  acronym: string;
  name: string;
  area: 'Clínica' | 'Cirúrgica' | 'Saúde Coletiva & Mental' | 'Pediatria & GO' | 'Diagnóstico & Básicas';
  instagramUrl: string;
  instagramHandle: string;
  logoUrl?: string;
  shape: M3ShapeVariant;
  description?: string;
}

export type DemandTopic =
  | 'Demanda de turma'
  | 'Demanda pessoal'
  | 'Dúvida'
  | 'Reclamação'
  | 'CAMBLU Mulher';

export type DemandStatus =
  | 'recebida'
  | 'em_analise'
  | 'aguardando_usuario'
  | 'respondida_usuario'
  | 'em_revisao'
  | 'finalizada';

export type DemandEventType =
  | 'abertura'
  | 'atualizacao'
  | 'solicitacao'
  | 'resposta_usuario'
  | 'finalizacao'
  | 'revisao'
  | 'avaliacao';

export type DemandAuthorRole = 'solicitante' | 'diretoria' | 'sistema';

export interface DemandAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath?: string;
  downloadUrl?: string;
  uploadedAt: string;
  uploadedBy: DemandAuthorRole;
}

export interface DemandEvent {
  id: string;
  sequence: number;
  type: DemandEventType;
  authorRole: DemandAuthorRole;
  authorLabel: string;
  title: string;
  message: string;
  attachments?: DemandAttachment[];
  requestedItems?: string[];
  dueDate?: string;
  requestFulfilled?: boolean;
  inReplyToEventId?: string;
  resultingStatus?: DemandStatus;
  notifiedByEmail?: boolean;
  createdAt: string;
}

export interface DemandEvaluation {
  rating: number; // 1..5
  comment?: string;
  submittedAt: string;
}

export interface DemandSubmission {
  id: string;
  protocolNumber: string;
  topic: DemandTopic;
  subject?: string;
  status: DemandStatus;
  trackingMode: 'account' | 'anonymous';
  ownerUid?: string | null;
  senderName?: string | null;
  senderEmail?: string | null;
  turma?: string | null;
  anonymous: boolean;
  confidential: boolean;
  userAllowsPublic?: boolean;
  isPublic?: boolean;
  publicDemandText?: string | null;
  publicResolutionText?: string | null;
  publishedAt?: string | null;
  message: string;
  events: DemandEvent[];
  pendingRequestCount: number;
  revisionCount: number;
  evaluation?: DemandEvaluation | null;
  dispatchedEmail: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  // Local/demo-only fields (never persisted to Firestore)
  accessKeyHash?: string;
  accessKeyDemo?: string;
}

export interface PublicDiaryEntry {
  id: string;
  protocolNumber: string;
  topic: DemandTopic;
  subject?: string | null;
  turma?: string | null;
  status: DemandStatus;
  publicDemandText: string;
  publicResolutionText?: string | null;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
}

export interface SavedAnonymousProtocol {
  protocolNumber: string;
  accessKey: string;
  topic: DemandTopic;
  subject?: string;
  savedAt: string;
}

export interface ClubPromotion {
  id: string;
  title: string;
  startDate: string; // YYYY-MM-DD
  goalCount: number;
  turmas: string[];
  prizeName: string;
  isTshirtPrize: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClubPromotionTurmaProgress {
  turma: string;
  count: number;
  goalCount: number;
  percent: number;
  goalReached: boolean;
}

export interface BoardDirector {
  email: string;
  name: string;
  cargo?: string;
  active: boolean;
  cambluMulherAccess: boolean;
  addedAt: string;
  addedByEmail?: string;
  updatedAt: string;
  updatedByEmail?: string;
}
