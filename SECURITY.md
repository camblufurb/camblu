# Política de Segurança

## Reportando Vulnerabilidades

Se você identificar qualquer vulnerabilidade de segurança, exposição acidental de dados pessoais ou falha nas regras do Firestore/Storage, **não abra uma issue pública**.

Entre em contato diretamente com a diretoria responsável pelo e-mail:
- **E-mail oficial:** `camblufurb@gmail.com` (Assunto: `[SEGURANÇA] Descrição resumida`)

Responderemos o mais rápido possível para coordenar a correção antes da divulgação.

---

## Boas Práticas Implementadas neste Repositório

1. **Segredos e Chaves de API:**
   - A chave restrita do Stripe (`STRIPE_RESTRICTED_KEY`), o segredo de webhook (`STRIPE_WEBHOOK_SECRET`), a chave da API transacional de e-mail (`RESEND_API_KEY`) e credenciais SMTP de fallback (`SMTP_PASS`) residem exclusivamente no **Google Cloud Secret Manager** utilizado pelas Cloud Functions v2.
   - As chamadas de IA (verificação de matrícula, transparência, atas e Lojinha) executam exclusivamente no servidor via **Vertex AI com ADC** da Service Account — nenhuma chave secreta de IA existe no frontend.
   - Apenas chaves públicas (`pk_live_*` do Stripe e configuração pública do Web App Firebase) ficam no cliente.
2. **Controle de Acesso (RBAC Dinâmico) e Sigilo:**
   - Acesso ao painel administrativo (`/back`) exige token Firebase Auth verificado (`email_verified == true`) pertencente à conta institucional principal (`camblufurb@gmail.com`) ou a uma conta ativa cadastrada em `boardDirectors/{emailLower}` (gerenciada exclusivamente pela conta principal).
   - O canal **CAMBLU Mulher** é isolado em coleção privada (`confidentialDemands`, inacessível pelo SDK do cliente) e exige permissão explícita `cambluMulherAccess` somada ao desbloqueio por **PIN de 6 dígitos** (`scrypt` com *salt* aleatório, bloqueio após tentativas inválidas e token de sessão assinado com **HMAC-SHA256**).
   - Anexos de processos da ouvidoria ficam em `demand-attachments/**` (bloqueados no Storage público), sendo enviados e baixados exclusivamente pelas Cloud Functions com verificação de autorização e *magic bytes* do arquivo.
   - Regras de [firestore.rules](firestore.rules) e [storage.rules](storage.rules) operam em modo *default-deny*, validam tipos/tamanhos de campos, bloqueiam uploads SVG em áreas públicas e impedem auto-escalação de privilégios ou alteração direta de CPF/assinatura.
3. **Privacidade & LGPD:**
   - Dados pessoais (CPF, telefone, e-mail) em `users/{uid}` são legíveis apenas pelo próprio titular e pela diretoria autenticada; a unicidade de CPF é reservada atomicamente no servidor via coleção privada `cpfIndex/{cpf}`.
   - Dados privados de gestões (`gestaoPrivateMeta`, contendo e-mails, CPFs e assinaturas) e rascunhos de atas (`meetingMinutes`) são segregados das coleções públicas (`gestoes` e `publicAtas`).
   - A API pública do Clube CAMBLU (`/api/clube/status`) recebe CPF ou e-mail como filtro de entrada e retorna **exclusivamente** `{ active, tier, tierCode, validUntil }`, nunca expondo dados cadastrais na resposta.
   - Os dados financeiros, o saldo atual (`currentBalanceCents` em `transparencyMeta/public`, exposto via `/api/transparency/public-balance`) e o catálogo público de atas (`/atas`) são abertos para auditoria discente, enquanto saldos projetados/investidos e configurações internas permanecem restritos ao `/back` em `transparencyMeta/config`.
   - Publicações no **Diário Oficial** (`/diario-oficial`) exigem autorização explícita do solicitante, nunca incluem relatos do CAMBLU Mulher e aplicam anonimização automática (`[REDACTED]`).
4. **Endurecimento de API, Rede e Cliente:**
   - **Rate Limiting em Camadas (`functions/src/rateLimiters.ts`):** limitadores pré-autenticação isolados por domínio (`express-rate-limit`) combinados com controle híbrido em Firestore/memória para rotas públicas, autenticação, checkout, ouvidoria, PIN do CAMBLU Mulher e operações administrativas.
   - **Cabeçalhos de Segurança e Anti-SSRF:** o backend Express aplica `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` e `Referrer-Policy: no-referrer` (complementando a CSP do Hosting), e leituras de arquivos no Storage (como PDFs de matrícula, assinaturas e imagens de referência) usam diretamente o Admin Storage SDK em vez de `fetch()` sobre URLs fornecidas pelo cliente.
   - **Validação de Identificadores e Criptografia:** IDs de documentos e protocolos passam por validação estrita antes de compor caminhos Firestore; códigos, tokens e identificadores aleatórios utilizam CSPRNG (`crypto.getRandomValues` / `node:crypto` via `src/lib/cryptoRandom.ts`), sem dependência de `Math.random()`.
   - **Armazenamento Seguro no Navegador:** dados sensíveis e de modo demonstração no cliente não são gravados em `localStorage`, operando em armazenamento efêmero em memória (`src/lib/ephemeralStore.ts`) com validação de URLs externas e bloqueio de esquemas perigosos (`javascript:`, `data:`).
