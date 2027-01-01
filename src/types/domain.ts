/** Vínculo acadêmico do usuário com o curso de Medicina da FURB. */
export type UserAffiliation = 'FURB' | 'externo';

/** Grade de tamanhos disponíveis para a camiseta de recepção dos calouros. */
export type TShirtSize = 'PP' | 'P' | 'M' | 'G' | 'GG' | 'XG' | 'XXG' | 'Baby Look P' | 'Baby Look M' | 'Baby Look G';

/** Nível de assinatura vigente no Clube CAMBLU. */
export type MembershipTier = 'none' | 'comum' | 'raro' | 'epico' | 'lendario';

/** Níveis pagos configuráveis do Clube CAMBLU. */
export type PaidMembershipTier = Exclude<MembershipTier, 'none'>;

/** Ciclo de cobrança da assinatura do Clube CAMBLU. */
export type MembershipCycle = 'mensal' | 'semestral';

/** Item de benefício exibido no cartão de um nível do Clube CAMBLU. */
export interface ClubPerkEntry {
  text: string;
  icon: string;
  isNewAtTier?: boolean;
  cascadeToHigherTiers?: boolean;
}

/** Linha da tabela comparativa lado a lado exibida em `/clube`. */
export interface ClubComparisonRow {
  feature: string;
  comum: string | boolean;
  raro: string | boolean;
  epico: string | boolean;
  lendario: string | boolean;
}

/** Regras automáticas de desconto aplicadas no site e no checkout Stripe para um nível do Clube. */
export interface ClubTierBenefitsConfig {
  /** Percentual de desconto na Lojinha Oficial (0 a 100). */
  shopDiscountPercent: number;
  /** Percentual de desconto em eventos regulares do CAMBLU (0 a 100; 100 = gratuito). */
  regularEventDiscountPercent: number;
  /** Percentual de desconto na SECIMED (0 a 100; 100 = gratuito). */
  secimedDiscountPercent: number;
}

/** Configuração editável de um nível específico do Clube CAMBLU. */
export interface ClubPlanConfigEntry {
  tier: PaidMembershipTier;
  name: string;
  levelLabel: string;
  tagline: string;
  monthlyCents: number;
  semesterCents: number;
  popular?: boolean;
  benefitsConfig: ClubTierBenefitsConfig;
  perks: ClubPerkEntry[];
}

/** Documento de configuração global do Clube CAMBLU (`clubConfig/plans` — sem PII). */
export interface ClubConfig {
  plans: Record<PaidMembershipTier, ClubPlanConfigEntry>;
  comparisonRows: ClubComparisonRow[];
  updatedAt: string;
}

/**
 * Perfil completo do estudante ou integrante da diretoria armazenado em `users/{uid}`.
 * Campos de CPF, assinatura do Clube e verificação de matrícula são controlados exclusivamente pelo servidor.
 */
export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  photoURL?: string;
  /** CPF normalizado contendo apenas os 11 dígitos numéricos. */
  cpf: string;
  /** Telefone/WhatsApp contendo apenas dígitos com DDD. */
  phone: string;
  affiliation: UserAffiliation;
  /** Número da turma (apenas dígitos) quando `affiliation === 'FURB'`. */
  turma?: string;
  isCalouro: boolean;
  tshirtSize?: TShirtSize;
  /** URL no Firebase Storage do PDF de resumo de matrícula enviado pelo acadêmico FURB. */
  enrollmentSummaryUrl?: string;
  enrollmentSummaryFileName?: string;
  enrollmentSummaryUploadedAt?: string;
  /** Indica se a matrícula em Medicina FURB foi validada para o semestre atual. */
  enrollmentVerified?: boolean;
  enrollmentVerifiedAt?: string;
  /** Data/hora limite (ISO 8601) de validade da verificação semestral da matrícula. */
  enrollmentVerifiedUntil?: string | null;
  enrollmentVerificationSemester?: string;
  enrollmentVerificationReason?: string;
  membershipTier: MembershipTier;
  membershipCycle?: MembershipCycle;
  /** Valor (em centavos) contratado na assinatura ativa vigente; preservado para assinantes antigos e limpo no cancelamento. */
  membershipPriceCents?: number | null;
  /** Benefícios percentuais garantidos na contratação da assinatura vigente; preservados mesmo se o plano for editado no `/back`. */
  membershipBenefitsConfig?: ClubTierBenefitsConfig | null;
  /** Data/hora limite (ISO 8601) da vigência atual do Clube CAMBLU. */
  membershipValidUntil?: string | null;
  membershipSubscribedAt?: string | null;
  membershipActive: boolean;
  role: 'student' | 'admin';
  profileCompleted: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Definição de uma sessão/credenciamento com QR Code próprio dentro de um lote de evento. */
export interface EventQrDefinition {
  id: string;
  label: string;
  /** Data e hora da sessão em formato ISO 8601. */
  dateTime: string;
  /** Carga horária contabilizada no certificado após o check-in desta sessão. */
  certificateHours: number;
}

/** Lote de ingressos configurado para um evento do CAMBLU. */
export interface EventLot {
  id: string;
  name: string;
  /** Preço unitário em centavos de BRL (taxas do Stripe absorvidas pelo CAMBLU). */
  priceCents: number;
  totalQuantity: number;
  soldQuantity: number;
  qrCodesPerTicket: number;
  qrDefinitions: EventQrDefinition[];
  active: boolean;
}

/** Posicionamento percentual e estilo tipográfico de um campo dinâmico sobre o template de certificado. */
export interface CertificateFieldPosition {
  /** Posição horizontal em percentual (0..100) a partir da borda esquerda. */
  xPercent: number;
  /** Posição vertical em percentual (0..100) a partir da borda superior. */
  yPercent: number;
  fontSizePt: number;
  /** Largura máxima imprimível do campo em percentual (15..95). */
  widthPercent?: number;
  colorHex: string;
  align: 'left' | 'center' | 'right';
}

/** Configuração visual do template PNG de certificado e coordenadas dos campos dinâmicos. */
export interface CertificateTemplateConfig {
  /** URL da arte base em PNG (ex.: exportada do Canva em A4 paisagem). */
  templateImageUrl: string;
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

/** Paleta de cores personalizada aplicada à página pública e destaques de um evento. */
export interface EventPaletteConfig {
  primary: string;
  secondary1: string;
  secondary2: string;
  background: string;
}

/** Alias mantido para compatibilidade com documentos antigos da SECIMED. */
export type SecimedPaletteConfig = EventPaletteConfig;

/** Evento oficial publicado no portal (simpósios, integrações, eventos acadêmicos e SECIMED). */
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

/** Instância individual de QR Code pertencente a um ingresso emitido. */
export interface TicketQrInstance {
  qrCode: string;
  definitionId: string;
  label: string;
  dateTime: string;
  certificateHours: number;
  checkedInAt?: string | null;
  checkedInBy?: string | null;
}

/** Registro auditável de transferência de titularidade de ingresso entre contas via CPF. */
export interface TicketTransferLog {
  fromUid: string;
  fromCpf: string;
  toUid: string;
  toCpf: string;
  transferredAt: string;
}

/** Ingresso emitido para um participante (via gratuidade do Clube ou pagamento Stripe). */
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
  /** Lista indexada dos códigos QR do ingresso para consulta direta no Firestore durante o check-in. */
  qrCodes?: string[];
  transferHistory: TicketTransferLog[];
  purchasedAt: string;
}

/**
 * Certificado oficial armazenado em `certificates/{certId}`.
 * Suporta tanto certificados de participação em eventos (`event`) quanto certificados de gestão (`gestao`).
 */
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
  /** Caminho privado no Firebase Storage do PDF original recortado com QR Code embutido. */
  pdfStoragePath?: string;
  /** Caminho privado no Firebase Storage da prévia WebP/PNG renderizada do PDF original. */
  previewStoragePath?: string;
  /** Modalidade/papel no evento (ex.: Ouvinte, Apresentador de Trabalho, Organização, Trabalho Científico). */
  roleLabel?: string;
  /** Título do trabalho científico quando aplicável. */
  workTitle?: string;
  /** DOI do trabalho publicado nos Anais, quando houver. */
  workDoi?: string;
  /** Identificação de origem da importação em lote. */
  sourceFile?: string;
  /** Página de origem no PDF consolidado importado. */
  sourcePage?: number;
}

/** Quantidade disponível em estoque para um tamanho específico de produto. */
export interface ProductSizeStock {
  size: string;
  stock: number;
}

/** Opção de cor/edição selecionável em um produto da Lojinha. */
export interface ProductColorOption {
  name: string;
  hex: string;
}

/** Blocos de imagens editoriais do produto usados no estúdio fotográfico da Lojinha. */
export interface ShopProductImageBlocks {
  furb_individual?: string[];
  furb_group?: string[];
  studio_gradient?: string[];
}

/** Tipo de serviço adicional selecionável no produto (Entrega Rápida ou personalizado). */
export type ProductExtraOptionType = 'fast_delivery' | 'other';

/** Configuração de adicional opcional cobrado por unidade na Lojinha. */
export interface ProductExtraOption {
  enabled: boolean;
  type: ProductExtraOptionType;
  label?: string;
  deliveryDays: number;
  priceCents: number;
}

/** Produto cadastrado no catálogo da Lojinha Oficial CAMBLU (`products/{productId}`). */
export interface ShopProduct {
  id: string;
  slug?: string;
  name: string;
  description: string;
  /** Preço base unitário em centavos de BRL (taxas do Stripe absorvidas pelo CAMBLU). */
  priceCents: number;
  images: string[];
  /** PNG isolado sem fundo usado nos cards de estúdio e na animação de arco até a sacola. */
  isolatedImageUrl?: string;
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

/** Tamanhos de lata disponíveis para o sistema Fardo de Energético. */
export type EnergyCanSize = '473ml' | '269ml';

/** Sabor individual cadastrado no sistema Fardo de Energético. */
export interface EnergyFlavorItem {
  id: string;
  name: string;
  subtitle?: string;
  sizes: EnergyCanSize[];
  image2dUrl: string;
  texture3dUrl?: string;
  accentHex: string;
  active: boolean;
}

/** Regras de preço e desconto por volume para um tamanho de lata. */
export interface EnergySizeTierConfig {
  unitPriceCents: number;
  discountThreshold: number;
  discountPercent: number;
}

/** Configuração global do produto especial Fardo de Energético (`energyPackConfig/main`). */
export interface EnergyPackConfig {
  enabled: boolean;
  title: string;
  subtitle: string;
  deliveryDayOfMonth: number;
  fastPickupEnabled: boolean;
  fastPickupDays: number;
  fastPickupPriceCents: number;
  sizes: Record<EnergyCanSize, EnergySizeTierConfig>;
  flavors: EnergyFlavorItem[];
  updatedAt: string;
}

/** Detalhamento de um fardo personalizado dentro de um pedido da Lojinha. */
export interface EnergyPackOrderFlavor {
  flavorId: string;
  flavorName: string;
  quantity: number;
}

export interface EnergyPackOrderMeta {
  size: EnergyCanSize;
  totalCans: number;
  flavors: EnergyPackOrderFlavor[];
  unitPriceCents: number;
  packDiscountPercent: number;
  packDiscountCents: number;
  fastPickup: boolean;
  fastPickupDays?: number;
  fastPickupPriceCents?: number;
  deliveryDayOfMonth: number;
}

/** Item individual consolidado dentro de um pedido da Lojinha. */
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
  energyPackMeta?: EnergyPackOrderMeta;
}

/** Pedido da Lojinha armazenado em `orders/{orderId}` (Stripe, venda externa ou doação). */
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

/** Natureza contábil de um lançamento financeiro no Portal da Transparência. */
export type TransparencyType = 'receita' | 'despesa' | 'ativo' | 'passivo';

/** Lançamento financeiro individual publicado em `transparencyEntries/{entryId}`. */
export interface TransparencyEntry {
  id: string;
  /** Nome da aba de origem na planilha (ex.: 'Dezembro', 'Janeiro', 'SECIMED'). */
  sheet: string;
  year: number;
  /** Data do lançamento no formato `YYYY-MM-DD`. */
  date: string;
  type: TransparencyType;
  /** Categoria contábil editável com sugestões padronizadas. */
  category: string;
  description: string;
  amountCents: number;
  spreadsheetId?: string;
  createdAt: string;
}

/**
 * Metadados do Portal da Transparência.
 * `currentBalanceCents` é publicado em `transparencyMeta/public` para exibição no portal `/transparencia`;
 * `projectedBalanceCents` e `investedBalanceCents` ficam restritos a `transparencyMeta/config` (somente diretoria).
 */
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

/** Edital ou chamada institucional divulgada em `/editais`. */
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

/** Paleta dinâmica da lombada derivada das cores de destaque da capa dos Anais. */
export interface AnaisSpinePalette {
  background: string;
  accent: string;
  text: string;
}

/** Edição publicada dos Anais da SECIMED (ISSN 3086-612X). */
export interface AnaisEdition {
  id: string;
  /** Título da edição (ex.: `XXIII SECIMED (2026)`). */
  editionTitle: string;
  year: number;
  issn: string;
  summary: string;
  pdfUrl: string;
  coverImageUrl?: string;
  /** Número da edição em algarismos romanos (ex.: `XXIII`). Derivado automaticamente quando ausente. */
  editionRoman?: string;
  /** Volume dos anais (ex.: `Vol. 23`). Derivado automaticamente quando ausente. */
  volume?: string;
  /** Paleta extraída da capa enviada no /back para renderização instantânea sem dependência de CORS. */
  spineColors?: AnaisSpinePalette;
  zenodoUrl?: string;
  publishedAt: string;
}

/** Cargos oficiais disponíveis na composição das gestões do CAMBLU. */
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

/** Variantes de formas geométricas Material Design 3 Expressive usadas em retratos e brasões. */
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

/** Integrante público de uma gestão histórica exibido em `/gestoes`. */
export interface GestaoMember {
  id: string;
  name: string;
  cargo: GestaoCargo;
  instagram?: string;
  /** URL da foto recortada em 1:1 ou avatar placeholder. */
  photoUrl: string;
  shape: M3ShapeVariant;
}

/** Registro público de uma gestão anual do CAMBLU (`gestoes/{gestaoId}`). */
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

/** Dados sensíveis de um integrante da gestão (e-mail, CPF e assinatura), mantidos apenas no `/back`. */
export interface GestaoMemberPrivateInfo {
  memberId: string;
  email?: string;
  cpf?: string;
  signatureUrl?: string;
  signatureStoragePath?: string;
  updatedAt?: string;
}

/**
 * Metadados administrativos privados de uma gestão (`gestaoPrivateMeta/{gestaoId}`).
 * Segregado de `gestoes` para nunca expor PII ou assinaturas na consulta pública.
 */
export interface GestaoPrivateMeta {
  /** Identificador coincidente com `GestaoTerm.id`. */
  id: string;
  gestaoId: string;
  hoursPerMeeting: number;
  countJustifiedHours?: boolean;
  minAttendancePercent?: number;
  membersMeta: Record<string, GestaoMemberPrivateInfo>;
  certificatesIssuedAt?: string | null;
  updatedAt: string;
}

/**
 * Situação de presença em reunião de gestão:
 * - `presente`: compareceu (conta carga horária);
 * - `abonada`: ausência abonada pela diretoria (conta carga horária);
 * - `justificado`: ausência justificada (conta apenas se `countJustifiedHours` estiver ativo);
 * - `ausente`: falta não justificada.
 */
export type MeetingAttendanceStatus = 'presente' | 'abonada' | 'justificado' | 'ausente';

/** Registro individual de chamada de um integrante em uma ata de reunião. */
export interface MeetingAttendanceEntry {
  memberId: string;
  name: string;
  cargo: GestaoCargo | string;
  photoUrl?: string;
  status: MeetingAttendanceStatus;
  justification?: string;
}

/** Aba ativa no editor de cada pauta da ata (`notes` = anotações brutas, `final` = texto formatado). */
export type AgendaEditorTab = 'notes' | 'final';

/** Item de pauta debatido em reunião de gestão. */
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

/** Natureza da reunião registrada em ata. */
export type MeetingMinuteType = 'ordinaria' | 'extraordinaria' | 'assembleia';

/** Estado de publicação da ata (`draft` = rascunho restrito ao `/back`, `published` = publicada). */
export type MeetingMinuteStatus = 'draft' | 'published';

/** Documento interno completo de uma ata em edição/gestão (`meetingMinutes/{minuteId}`). */
export interface MeetingMinute {
  id: string;
  ataNumber: number;
  title: string;
  meetingType: MeetingMinuteType;
  /** Data da reunião no formato `YYYY-MM-DD`. */
  meetingDate: string;
  /** Horário de início no formato `HH:mm`. */
  startTime: string;
  /** Horário de encerramento no formato `HH:mm`. */
  endTime: string;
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

/**
 * Snapshot sanitizado de uma ata publicada em `publicAtas/{ataId}` para o Portal da Transparência.
 * Não armazena anotações brutas nem dados privados dos integrantes.
 */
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

/** Liga Acadêmica de Medicina da FURB cadastrada no diretório `/ligas`. */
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

/** Categoria temática de uma demanda protocolada na Ouvidoria ou no canal CAMBLU Mulher. */
export type DemandTopic =
  | 'Demanda de turma'
  | 'Demanda pessoal'
  | 'Dúvida'
  | 'Reclamação'
  | 'CAMBLU Mulher';

/** Estado atual da tramitação de um processo da Ouvidoria. */
export type DemandStatus =
  | 'recebida'
  | 'em_analise'
  | 'aguardando_usuario'
  | 'respondida_usuario'
  | 'em_revisao'
  | 'finalizada';

/** Tipo de movimentação registrada na linha do tempo de uma demanda. */
export type DemandEventType =
  | 'abertura'
  | 'atualizacao'
  | 'solicitacao'
  | 'resposta_usuario'
  | 'finalizacao'
  | 'revisao'
  | 'avaliacao';

/** Papel do autor de uma movimentação ou anexo no histórico do processo. */
export type DemandAuthorRole = 'solicitante' | 'diretoria' | 'sistema';

/** Metadados de um anexo privado vinculado a uma movimentação de demanda. */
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

/** Movimentação individual na linha do tempo de um processo da Ouvidoria. */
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
  /** Protocolo de origem quando o evento foi trazido de outra demanda unificada. */
  sourceProtocolNumber?: string;
  createdAt: string;
}

/** Avaliação de satisfação registrada pelo solicitante após a conclusão do protocolo. */
export interface DemandEvaluation {
  /** Nota inteira de 1 a 5 estrelas. */
  rating: number;
  comment?: string;
  submittedAt: string;
}

/**
 * Processo completo de Ouvidoria ou relato sigiloso CAMBLU Mulher.
 * Processos regulares residem em `demands/{id}` e relatos sigilosos em `confidentialDemands/{id}`.
 */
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
  /** IDs de todos os remetentes autenticados com acesso compartilhado (após unificação). */
  participantUids?: string[];
  /** Protocolos de origem absorvidos na unificação deste processo. */
  mergedProtocols?: string[];
  /** IDs de origem absorvidos na unificação (usado para resolver anexos históricos). */
  mergedSourceIds?: string[];
  /** Preenchido apenas nos processos secundários já unificados em outro protocolo. */
  mergedIntoId?: string | null;
  mergedIntoProtocol?: string | null;
  /** Marcador retornado pela API para indicar acesso compartilhado em processos unificados sem expor `participantUids`. */
  sharedWithViewer?: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  /** Campos exclusivos de publicação anonimizada no Diário Oficial. */
  publicSubject?: string | null;
  publicEvents?: PublicDiaryEvent[];
  /** Chave de acesso anônima (exibida exclusivamente para a diretoria no `/back`). */
  accessKey?: string | null;
  /** Campos exclusivos do modo demonstração local (nunca enviados ao cliente pela API real). */
  accessKeyHash?: string;
  accessKeyDemo?: string;
}

/** Evento anonimizado (`[REDACTED]`) exibido nos autos públicos do Diário Oficial. */
export interface PublicDiaryEvent {
  id: string;
  sequence: number;
  type: DemandEventType;
  authorRole: DemandAuthorRole;
  authorLabel: string;
  title: string;
  message: string;
  requestedItems?: string[];
  dueDate?: string;
  resultingStatus?: DemandStatus;
  createdAt: string;
}

/** Registro anonimizado (`[REDACTED]`) publicado no Diário Oficial (`publicDiary/{id}`). */
export interface PublicDiaryEntry {
  id: string;
  protocolNumber: string;
  topic: DemandTopic;
  subject?: string | null;
  turma?: string | null;
  status: DemandStatus;
  publicDemandText: string;
  publicResolutionText?: string | null;
  events?: PublicDiaryEvent[];
  mergedProtocols?: string[];
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
}

/** Credencial de protocolo anônimo salva opcionalmente no navegador do solicitante. */
export interface SavedAnonymousProtocol {
  protocolNumber: string;
  accessKey: string;
  topic: DemandTopic;
  subject?: string;
  savedAt: string;
}

/** Campanha de Promoção por Turma do Clube CAMBLU (`clubPromotions/{promoId}`). */
export interface ClubPromotion {
  id: string;
  title: string;
  /** Data inicial de contagem das assinaturas no formato `YYYY-MM-DD`. */
  startDate: string;
  goalCount: number;
  turmas: string[];
  prizeName: string;
  isTshirtPrize: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Progresso agregado de uma turma específica dentro de uma Promoção do Clube. */
export interface ClubPromotionTurmaProgress {
  turma: string;
  count: number;
  goalCount: number;
  percent: number;
  goalReached: boolean;
}

/** Registro de permissão RBAC de uma diretora ou diretor em `boardDirectors/{emailLower}`. */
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
