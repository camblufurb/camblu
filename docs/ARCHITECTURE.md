# Arquitetura do Sistema — CAMBLU

## Visão Geral

O portal utiliza uma arquitetura **100% Firebase** integrada ao **Google Cloud Vertex AI** e **Stripe**, unificando hospedagem estática via CDN, autenticação Google, banco NoSQL em tempo real, armazenamento privado/público e backend HTTP serverless:

1. **Firebase Hosting ([firebase.json](../firebase.json)):** serve o bundle compilado em `dist/` com cabeçalhos de segurança (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`), cache imutável em `/assets/**` e HTTPS automático para `camblu.org` e `camblu.web.app`:
   - `/eventos/*` → encaminhado à Cloud Function `eventSocialPreview` para injeção de OpenGraph e JSON-LD (`Event`) antes de entregar a SPA.
   - `/lojinha/*` → encaminhado à Cloud Function `socialPreview` para injeção de OpenGraph e JSON-LD (`Product`).
   - `/api/**` e `/sitemap.xml` → encaminhados à Cloud Function HTTP `api` (`southamerica-east1`).
   - Demais rotas (`**`) → retornam `/index.html` (roteamento client-side React Router 7).

2. **Firebase Authentication & RBAC Dinâmico (`functions/src/governance.ts`):**
   - Login exclusivo via provedor **Google** (`email_verified == true` obrigatório para operações privilegiadas).
   - **Conta institucional principal (`camblufurb@gmail.com`):** acesso administrativo integral permanente e autoridade exclusiva para gerenciar diretoras/diretores.
   - **Diretoria dinâmica (`boardDirectors/{emailLower}`):** contas autorizadas pela conta principal recebem acesso ao painel `/back` e, opcionalmente, permissão individual `cambluMulherAccess`.
   - O endpoint `POST /api/auth/sync-claims` sincroniza *custom claims* (`cambluAdmin`, `cambluPrimaryAdmin`, `cambluMulherAccess`) para alinhamento com as regras de Storage, e a revogação de acesso limpa claims e revoga *refresh tokens*.

---

## Modelo de Dados — Cloud Firestore (Standard)

As políticas de leitura e escrita são aplicadas em [firestore.rules](../firestore.rules) (com bloqueio *default-deny* para qualquer coleção não listada) e os índices compostos em [firestore.indexes.json](../firestore.indexes.json).

### Coleções de Usuários, Eventos, Lojinha e Clube
- `users/{uid}` — perfil acadêmico (nome, CPF normalizado, e-mail, celular, vínculo FURB/turma ou externo, calouro/camiseta, resumo de matrícula + status de verificação semestral) e metadados da assinatura do Clube (`membershipTier`, `membershipCycle`, `membershipActive`, `membershipValidUntil`, `stripeCustomerId`, `stripeSubscriptionId`). Leitura pelo titular ou admin; alterações de CPF passam atomicamente por `/api/profile/save` e campos de assinatura/verificação são controlados exclusivamente pelo servidor.
- `events/{eventId}` — catálogo de eventos (presencial/virtual/misto, capacidade, lotes, definições de QR Code, paleta visual e mapeamento do template de certificado). Leitura pública apenas para `published == true`.
- `tickets/{ticketId}` — ingressos emitidos (gratuidade Clube ou Stripe), instâncias de QR Code (`qrInstances` e array indexado `qrCodes`), marcações de check-in e histórico de transferência por CPF. Leitura restrita ao titular (`ownerUid`) ou admin; escrita apenas via Admin SDK/admin.
- `certificates/{certId}` — certificados de eventos e certificados de fim de gestão (`certificateKind: 'event' | 'gestao'`), acessíveis pelo titular (`ownerUid` ou `ownerEmail` verificado) ou admin, com validação pública mascarada via `GET /api/certificates/verify`.
- `products/{productId}` — catálogo da Lojinha (slug, galeria/blocos de imagem, tamanhos com estoque, cores, opção adicional de entrega/serviço). Leitura pública apenas para `active == true`.
- `energyPackConfig/main` — configuração do módulo **Fardo de Energético 3D** (preços, lotes, sabores/texturas e disponibilidade na Lojinha).
- `orders/{orderId}` — pedidos da Lojinha e de Fardos de Energético (Stripe PIX/Cartão ou lançamentos externos/doações), itens, descontos e status de entrega. Leitura restrita ao comprador (`buyerUid`) ou admin.
- `clubConfig/plans` — configuração dinâmica dos planos do Clube CAMBLU (nomes, preços mensal/semestral, benefícios e matriz comparativa), editável em `/back/clube/planos`.
- `clubPromotions/{promoId}` — campanhas de Promoção por Turma (meta, data inicial, prêmio e turmas elegíveis). Leitura pública; ranking agregado calculado no servidor em `GET /api/clube/promocao/:id` sem expor PII.

### Transparência, Atas ABNT e Conteúdo Institucional
- `transparencyEntries/{entryId}` — lançamentos financeiros públicos (`receita`, `despesa`, `ativo`, `passivo`), sem armazenamento de saldo em conta.
- `transparencyMeta/public` — metadados públicos (saldo atual `currentBalanceCents` exposto via `GET /api/transparency/public-balance`, link do Drive, URL da planilha, categorias padronizadas e carimbo de sincronização).
- `transparencyMeta/config` — configurações administrativas restritas ao `/back` (saldos projetado e investido e parâmetros internos).
- `gestoes/{gestaoId}` — gestão ativa e registros sincronizados do histórico de gestões (foto 1:1, cargo, moldura M3); o arquivo histórico consolidado de gestões passadas também é servido via JSON no Storage (`catalog/gestoes-archive.json`).
- `gestaoPrivateMeta/{gestaoId}` — metadados restritos à diretoria (e-mails, CPFs, caminhos de assinaturas no Storage e carga horária por reunião), segregados da coleção pública `gestoes`.
- `meetingMinutes/{minuteId}` — rascunhos internos de atas, anotações brutas e lista de chamada (acesso restrito à diretoria).
- `publicAtas/{ataId}` — atas publicadas em `/atas` (resumo público e link do PDF ABNT, sem anotações internas nem PII).
- `editais/{id}`, `anais/{id}` — coleções institucionais públicas com escrita administrativa (`ligas` migradas para catálogo JSON no Storage em `catalog/ligas.json` com backups automáticos).

### Ouvidoria, Diário Oficial, CAMBLU Mulher e Coleções Internas
- `demands/{demandId}` — processos regulares de demandas/ouvidoria (conta Google ou anônimo com chave de acesso em hash SHA-256). Leitura pelo titular autenticado ou admin; consultas anônimas e todas as mutações de solicitantes passam pelas Cloud Functions.
- `confidentialDemands/{demandId}` — relatos sigilosos do canal **CAMBLU Mulher**. Bloqueada integralmente no client (`allow read, write: if false`); acesso exclusivo via Cloud Functions após verificação de diretora autorizada + PIN de 6 dígitos (token HMAC).
- `publicDiary/{diaryId}` — publicações anonimizadas (`[REDACTED]`) autorizadas pelo solicitante para o Diário Oficial.
- `boardDirectors/{emailLower}` — registro de diretoras/diretores autorizados (escrita bloqueada no client; gerenciada pela conta principal via `/api/admin/directors`).
- `cpfIndex/{cpf}`, `systemCounters/{id}`, `systemSecrets/{id}`, `rateLimits/{id}`, `checkoutDrafts/{id}`, `fulfillmentAlerts/{id}` — coleções estritamente internas (Admin SDK apenas).

---

## Armazenamento — Firebase Storage ([storage.rules](../storage.rules))

- `catalog/{fileName}` — catálogos públicos em JSON (`ligas.json` e `gestoes-archive.json`); leitura pública e escrita bloqueada no cliente (atualizados exclusivamente via Cloud Functions / Admin SDK em [catalogStorage.ts](../functions/src/catalogStorage.ts) com proteção anti-wipe e snapshot de backup).
- `catalog-backups/**` — cofre *append-only* de backups automáticos dos catálogos (leitura restrita à diretoria; escrita exclusiva via Admin SDK).
- `public/**` — leitura pública; escrita admin restrita a imagens raster seguras (`jpeg`, `png`, `webp`, `gif`, `avif`, bloqueando SVG) e `application/pdf` até 25 MB (capas, fotos da Lojinha, templates de certificado, editais, anais, logos de ligas em `public/ligas/` com exclusão bloqueada no cliente, fotos de gestão e PDFs de atas publicadas em `public/atas/`).
- `admin/**` — leitura e escrita exclusivas de administradores (`admin/ai-ref/` para fotos de referência do campus FURB, assinaturas de gestão e exportações internas).
- `enrollment-summaries/{uid}/resumo-matricula.pdf` — PDF de resumo de matrícula FURB (caminho fixo, máx. 10 MB, apenas `application/pdf`), restrito ao titular (`uid`) e administradores.
- `demand-attachments/**` — anexos privados de demandas e CAMBLU Mulher (`allow read, write: if false`); upload e download ocorrem exclusivamente via Cloud Functions após verificação de autorização e *magic bytes*.

---

## Backend Serverless — Cloud Functions v2 (`functions/src/`)

A API Express roda em Node 22 na região `southamerica-east1` (timeout de 180s), com [index.ts](../functions/src/index.ts) atuando como composição enxuta (CORS, cabeçalhos de segurança, montagem de routers e exports das functions) sobre módulos especializados:

- **Segurança & Rate Limiting ([rateLimiters.ts](../functions/src/rateLimiters.ts), [securityHelpers.ts](../functions/src/securityHelpers.ts)):** limitadores pré-autenticação isolados por domínio (`express-rate-limit`), validação estrita de IDs Firestore e leitura direta do Admin Storage SDK (sem SSRF).
- **Pagamentos & Webhook Stripe ([checkoutAndTicketsRoutes.ts](../functions/src/checkoutAndTicketsRoutes.ts), [stripeWebhookRoutes.ts](../functions/src/stripeWebhookRoutes.ts), [pricing.ts](../functions/src/pricing.ts)):** `POST /api/checkout/event`, `POST /api/checkout/shop`, `POST /api/checkout/energy-pack`, `POST /api/checkout/membership`, `POST /api/club/cancel` e `POST /api/stripe/webhook` (com `rawBody` assinado, emissão atômica de ingressos/pedidos e ativação idempotente de assinaturas).
- **Clube, Carteirinha, Certificados & Catálogos ([clubAndPublicRoutes.ts](../functions/src/clubAndPublicRoutes.ts), [clubConfig.ts](../functions/src/clubConfig.ts), [clubComparisonVerifier.ts](../functions/src/clubComparisonVerifier.ts), [catalogStorage.ts](../functions/src/catalogStorage.ts)):** `GET /api/clube/status`, `GET /api/clube/promocao/:id`, `GET /api/clube/cartao/verify`, `GET /api/certificates/verify`, `POST /api/tickets/transfer`, `POST /api/tickets/checkin`, editor de planos do Clube e rotas administrativas de publicação/backup de catálogos no Storage.
- **Lojinha & Fardo de Energético 3D ([shopRoutes.ts](../functions/src/shopRoutes.ts), [energyPack.ts](../functions/src/energyPack.ts), [energyTextureGenerator.ts](../functions/src/energyTextureGenerator.ts), [productImageGenerator.ts](../functions/src/productImageGenerator.ts), [productDescriptionGenerator.ts](../functions/src/productDescriptionGenerator.ts)):** `GET /api/shop/hero-ranking`, `GET /api/shop/ai-refs`, `POST /api/shop/generate-images`, `POST /api/shop/generate-description` e geração de texturas 3D via Vertex AI ADC ([geminiClient.ts](../functions/src/geminiClient.ts)).
- **Transparência ([transparencyRoutes.ts](../functions/src/transparencyRoutes.ts), [transparencyCategorizer.ts](../functions/src/transparencyCategorizer.ts), [transparencyAuditor.ts](../functions/src/transparencyAuditor.ts)):** `GET /api/transparency/public-balance`, `POST /api/transparency/categorize` e `POST /api/transparency/audit-month`.
- **Perfil & Governança ([profileRoutes.ts](../functions/src/profileRoutes.ts), [governance.ts](../functions/src/governance.ts), [enrollmentVerifier.ts](../functions/src/enrollmentVerifier.ts), [gestaoBulkValidator.ts](../functions/src/gestaoBulkValidator.ts)):** `POST /api/profile/save` (reserva atômica em `cpfIndex`), `POST /api/profile/verify-enrollment` (auditoria de PDF de matrícula via Vertex AI), `POST /api/auth/sync-claims`, CRUD em `/api/admin/directors`, revogação de gestão anterior, validação em massa de integrantes e backfill de CPF.
- **Atas ABNT & Certificados de Gestão ([minutesRoutes.ts](../functions/src/minutesRoutes.ts), [minutesFormatter.ts](../functions/src/minutesFormatter.ts)):** `POST /api/minutes/format`, proxy seguro de assinaturas no Storage e `POST /api/minutes/issue-certificates` (emissão em lote por frequência + notificação por e-mail via [emailService.ts](../functions/src/emailService.ts)).
- **Ouvidoria, Diário Oficial & CAMBLU Mulher ([demandsPublicRoutes.ts](../functions/src/demandsPublicRoutes.ts), [demandsAdminRoutes.ts](../functions/src/demandsAdminRoutes.ts), [demandsHelpers.ts](../functions/src/demandsHelpers.ts), [mulherPinRoutes.ts](../functions/src/mulherPinRoutes.ts), [demands.ts](../functions/src/demands.ts)):** `/api/demands/send`, `/mine`, `/confidential/list`, `/lookup`, `/:id/attachments`, `/:id/respond`, `/:id/evaluate`, `/:id/reopen`, `/:id/admin-action`, `/admin-create`, `/:id/diary`, `/:id/public-consent`, `/redact-ai` e gerenciamento do PIN (`/mulher-pin/status`, `/setup`, `/verify`, `/recover`, `/reset`).
- **SEO & Previews ([seo.ts](../functions/src/seo.ts), [socialPreview.ts](../functions/src/socialPreview.ts)):** `GET /sitemap.xml`, `eventSocialPreview` e `socialPreview`.

---

## Renderização de Documentos no Cliente (`pdf-lib` + Canvas)

- **Certificados (`src/lib/certificateRenderer.ts`):** combina o template PNG enviado no `/back` (referência visual em [docs/references/](./references/README.md)) com nome, CPF, carga horária, código de autenticidade e QR Code de validação, exportando em **PNG** e **PDF** no navegador.
- **Atas ABNT (`src/lib/abntAtaPdfExporter.ts`):** gera PDF oficial com margens ABNT, brasão monocromático do CAMBLU, lista de presença, pautas formatadas e assinaturas em PNG carregadas do Storage administrativo.
- **Dossiê de Demandas (`src/lib/demandPdfExporter.ts`)** e **Relatório de Frequência CSV (`src/lib/gestaoAttendanceReportExporter.ts`)** gerados localmente no navegador sem tráfego adicional de arquivos.
