# Referência de Infraestrutura — Firebase, Stripe & Vertex AI

Especificação técnica dos serviços em nuvem, variáveis, segredos e comandos de deploy utilizados pela plataforma do CAMBLU.

## Projeto e Regiões

- **Projeto Firebase / GCP:** `camblu` (`southamerica-east1` — São Paulo).
- **Firebase Hosting & CDN:** serve o SPA em `dist/` com cabeçalhos de segurança definidos em [firebase.json](../firebase.json) e encaminhamentos dinâmicos:
  - `/eventos/*` → Cloud Function `eventSocialPreview` (`southamerica-east1`)
  - `/lojinha/*` → Cloud Function `socialPreview` (`southamerica-east1`)
  - `/api/**` e `/sitemap.xml` → Cloud Function `api` (`southamerica-east1`)
- **Firebase Authentication:** provedor Google Sign-In associado aos domínios autorizados de produção (`camblu.org`, `www.camblu.org`, `camblu.web.app`, `camblu.firebaseapp.com`).
- **Cloud Firestore:** edição **Standard** em `southamerica-east1`, protegido por [firestore.rules](../firestore.rules) e indexado em [firestore.indexes.json](../firestore.indexes.json).
- **Cloud Storage:** bucket `camblu.firebasestorage.app` em `southamerica-east1`, protegido por [storage.rules](../storage.rules).
- **Google Cloud Vertex AI:** utilizado exclusivamente no backend (`functions/src/geminiClient.ts`) via **Application Default Credentials (ADC)** da Service Account das Cloud Functions, sem chaves de API expostas no frontend.
  - Exige a API `aiplatform.googleapis.com` habilitada no projeto GCP e a permissão IAM `roles/aiplatform.user` atribuída à Service Account de execução das Cloud Functions.

## Variáveis e Segredos

- **Variáveis públicas de frontend (`.env.local`):** definidas em [.env.example](../.env.example):
  - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`
  - `VITE_STRIPE_PUBLISHABLE_KEY` (`pk_live_*`)
  - `VITE_API_BASE_URL` (padrão `/api`) e `VITE_ADMIN_EMAIL` (padrão `camblufurb@gmail.com`)
- **Segredos serverless (Google Cloud Secret Manager — declarados em `functions/src/index.ts`):**
  - `STRIPE_RESTRICTED_KEY` — chave restrita para criação de sessões Checkout e consulta/cancelamento de assinaturas.
  - `STRIPE_WEBHOOK_SECRET` — segredo (`whsec_*`) para verificação criptográfica da assinatura do webhook em `POST /api/stripe/webhook`.
  - `RESEND_API_KEY` — chave de API do Resend para envio transacional via HTTPS com remetente `no-reply@camblu.org` (exige registros DNS SPF/DKIM no domínio `camblu.org`).
  - `SMTP_PASS` — senha de aplicativo SMTP (fallback opcional de transição via Gmail) para envio de notificações institucionais (demandas, recuperação de PIN do CAMBLU Mulher e emissão de certificados de gestão).
- **Variáveis opcionais de ambiente das Functions:**
  - `EMAIL_FROM` (padrão `"Portal CAMBLU" <no-reply@camblu.org>`)
  - `STORAGE_BUCKET` (padrão `camblu.firebasestorage.app`)
  - `SITE_ORIGIN` (padrão `https://camblu.org`; domínio canônico principal centralizado em `camblu.org`, aceitando também origens CORS permitidas de `www.camblu.org`, `camblu.web.app` e `camblu.firebaseapp.com`)

## Eventos de Webhook Stripe

O endpoint `POST /api/stripe/webhook` valida o cabeçalho `stripe-signature` usando `req.rawBody` e processa os seguintes eventos:

- `checkout.session.completed` — emissão atômica de ingressos, criação de pedidos da Lojinha e de Fardos de Energético com baixa de estoque e ativação idempotente de assinatura do Clube CAMBLU.
- `checkout.session.async_payment_succeeded` — confirmação tardia de pagamentos assíncronos (como PIX).
- `invoice.paid` e `invoice.payment_succeeded` — renovação automática de `membershipValidUntil` em assinaturas mensais recorrentes.
- `invoice.payment_failed` — registro de falha de cobrança recorrente (`lastPaymentFailedAt`).
- `customer.subscription.deleted` — desativação imediata da assinatura do Clube no documento do usuário.

## Carga de Referências, Migração de Catálogos & Deploy Manual

1. **Enviar fotos de referência do campus FURB para o Storage privado (`admin/ai-ref/`):**
   ```bash
   npm run upload:ai-refs
   ```
   *(Requer credenciais ADC autenticadas via `gcloud auth application-default login`.)*

2. **Migrar catálogos de Ligas e Gestões passadas para o Firebase Storage (`catalog/*.json` + `catalog-backups/`):**
   ```bash
   npm run migrate:catalog-storage
   ```

3. **Publicar alterações completas (Hosting, Cloud Functions, Regras e Índices):**
   ```bash
   npm run typecheck
   npm --prefix functions run typecheck
   npm test
   npm run build
   firebase deploy --only hosting,functions,firestore:rules,firestore:indexes,storage
   ```
