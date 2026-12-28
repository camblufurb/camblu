# CAMBLU — Portal Oficial (Medicina FURB)

Portal oficial do **Centro Acadêmico de Medicina de Blumenau (CAMBLU)**, fundado em 1990 para representar os acadêmicos do curso de Medicina da Universidade Regional de Blumenau (FURB).

Construído com **Material Design 3 / Material You Expressive**, tipografia **Roboto Flex**, arquitetura **100% Firebase** (Hosting, Auth Google, Cloud Firestore, Cloud Storage e Cloud Functions v2), pagamentos digitais **Stripe** e recursos de automação inteligente via **Vertex AI (ADC)**.

---

## Sumário

- [Funcionalidades](#funcionalidades)
- [Arquitetura e Stack](#arquitetura-e-stack)
- [Rotas da Plataforma](#rotas-da-plataforma)
- [Desenvolvimento Local](#desenvolvimento-local)
- [Scripts Disponíveis](#scripts-disponíveis)
- [Documentação Técnica](#documentação-técnica)
- [Segurança e Privacidade](#segurança-e-privacidade)
- [Licença](#licença)

---

## Funcionalidades

- **Autenticação Google & Perfil Acadêmico:** login via conta Google com cadastro validado (Nome, CPF com reserva atômica de unicidade, e-mail, WhatsApp, vínculo FURB/turma ou Externo, camiseta para calouros e envio do **Resumo de Matrícula FURB em PDF** com verificação semestral automatizada).
- **Eventos, Ingressos, QR Codes & Certificados:**
  - Páginas individuais (`/eventos/:slug`) com paleta personalizável e meta tags dinâmicas (*OpenGraph* e JSON-LD).
  - Múltiplos lotes com `N` QR Codes de alta entropia por ingresso (data/hora e carga horária individuais) e eventos presenciais, mistos ou virtuais.
  - Transferência atômica de ingressos entre contas cadastradas via **CPF** e histórico pessoal (`/meus-ingressos/historico`).
  - Credenciamento via leitor de QR Code e busca por CPF no `/back`, com emissão automática de **certificados em PDF e PNG** sobre template personalizado e validação pública em `/certificados/validar/:codigo`.
- **Lojinha Oficial & Fardo de Energético 3D:** catálogo com páginas individuais (`/lojinha/:slug`), galeria por blocos com lightbox, cores/tamanhos com controle de estoque, adicional opcional (*Entrega Rápida* ou personalizado), **Fardo de Energético 3D** (`/lojinha/fardo-de-energetico` em Three.js com gerador de texturas por IA), desconto automático de 10% do Clube CAMBLU, sacola compartilhada com checkout Stripe (PIX e Cartão), histórico de pedidos (`/meus-pedidos`), estúdio assistido por IA para descrições/fotos e checklist de entrega no `/back`.
- **Clube CAMBLU & Carteirinha Digital:**
  - Planos **Comum**, **Raro**, **Épico** e **Lendário** editáveis em `/back/clube/planos` (ciclos mensal e semestral, tabela comparativa validada por IA e cancelamento pelo perfil).
  - **Carteirinha de Estudante Digital** reativa ao giroscópio sob a **Lei Federal nº 12.933/2013**, condicionada à assinatura ativa e matrícula FURB verificada no semestre, com validação pública em `/clube/cartao/validar/:uid`.
  - **Promoções por Turma** com página pública de progresso (`/clube/promocao/:promoId`) e exportação de participantes em `.txt` no `/back`.
  - API pública de status para parceiros (`GET /api/clube/status`).
- **Transparência Financeira & Atas ABNT:**
  - Sincronização com Google Sheets preservando histórico multi-planilha, exposição do saldo atual público (`/api/transparency/public-balance`), gráficos mensais (separando SECIMED), categorias padronizadas com auditoria assistida por IA, mapa de calor anual (*heatmap*) e exportação de lâminas **1080×1350 px** no `/back`.
  - **Sistema completo de Atas de Reunião (`/back/atas` e `/atas`):** editor com salvamento automático, controle de presença/chamada (presente, abonada, justificado, ausente), importação de demandas abertas, revisão de texto para linguagem clara e objetiva, assinaturas dos membros da gestão, geração de **PDF no padrão ABNT**, catálogo público de atas em `/atas` e emissão em lote de **certificados de fim de gestão**.
- **Ouvidoria, Diário Oficial & CAMBLU Mulher:**
  - Central de demandas com acompanhamento autenticado (Conta Google) ou anônimo (protocolo + chave de acesso), anexos privados validados por *magic bytes*, linha do tempo de movimentações, pedido de revisão, avaliação e exportação em PDF.
  - **Diário Oficial (`/diario-oficial`):** publicação seletiva de resoluções autorizadas pelo solicitante com anonimização (`[REDACTED]`).
  - **CAMBLU Mulher (`/camblu-mulher`):** canal sigiloso isolado em coleção exclusiva (`confidentialDemands`), acessível apenas às diretoras autorizadas no `/back` mediante PIN de 6 dígitos (`scrypt`) e token HMAC de sessão.
- **Governança & Vida Estudantil:** RBAC dinâmico de diretoria (`/back/gestoes`) com revogação automática na troca de gestão e atualização em massa de integrantes, Calendário Acadêmico com `.ics`, Editais em PDF, **35 Ligas Acadêmicas**, **SECIMED / Anais (ISSN 3086-612X)**, **Instituições Estudantis** (`CAMBLU`, `DCE FURB`, `AAARIH`, `IFMSA Brazil FURB`), **Sobre & Espaços**, **Manual do Calouro** e **Política de Privacidade (LGPD)**.

---

## Arquitetura e Stack

```mermaid
flowchart LR
    U["Usuário / Estudante"] --> H["Firebase Hosting (CDN + SSL + CSP)"]
    H --> SPA["SPA React 19 + Vite + TypeScript (M3 Expressive)"]
    H -->|"/eventos/:slug"| OG1["Cloud Function: eventSocialPreview"]
    H -->|"/lojinha/:slug"| OG2["Cloud Function: socialPreview"]
    H -->|"/api/* e /sitemap.xml"| API["Cloud Functions v2 (Express / Node 22)"]
    SPA -->|"Google Sign-In"| Auth["Firebase Authentication + Custom Claims"]
    SPA -->|"Leitura/Escrita com Rules"| FS["Cloud Firestore (Standard)"]
    SPA -->|"Uploads/Downloads com Rules"| ST["Firebase Storage"]
    API -->|"Admin SDK"| FS
    API -->|"Admin SDK"| ST
    API -->|"Vertex AI (ADC)"| VAI["Google Cloud Vertex AI"]
    API -->|"Secret Manager"| Stripe["Stripe Checkout (PIX / Cartão)"]
    Stripe -->|"Webhook Assinado"| API
    API -->|"Resend API (fallback SMTP)"| Mail["no-reply@camblu.org"]
```

- **Frontend:** Vite 8 + React 19 + TypeScript 7 (`strict: true`) + React Router 7 + Three.js (`three`)
- **Design System:** Material Design 3 / Material You Expressive (`Roboto Flex`, `Climate Crisis` e `Material Symbols`), tema claro em Português (`pt-BR`) com suporte a `prefers-reduced-motion`
- **Backend & Infra:** Firebase Hosting, Authentication (Google), Cloud Firestore (Standard), Cloud Storage (incluindo catálogos JSON com backup automático), Cloud Functions v2 (Node 22 + Express modular + TypeScript), Resend e Google Cloud Vertex AI (ADC)
- **Documentos, 3D & QR:** `pdf-lib`, `qrcode`, `html5-qrcode`, `three`

---

## Rotas da Plataforma

### Páginas Públicas e do Estudante

| Rota | Descrição | Acesso |
| :--- | :--- | :--- |
| `/` | Visão geral e direcionamento para todas as frentes do portal | Público |
| `/sobre` e `/espacos` | História do CAMBLU e espaços no Edifício Cristina | Público |
| `/medfurb` | Sobre o curso, matriz curricular, SAEME, auxílios, estágios e TCC | Público |
| `/medfurb/instituicoes` | Instituições estudantis (`CAMBLU`, `DCE FURB`, `AAARIH`, `IFMSA`) | Público |
| `/eventos` e `/eventos/:slug` | Catálogo e página do evento (com OpenGraph/JSON-LD dinâmico) | Público |
| `/meus-ingressos` e `/meus-ingressos/historico` | QR Codes dos ingressos, transferência por CPF e histórico | Autenticado |
| `/meus-pedidos` | Histórico de pedidos e entregas da Lojinha | Autenticado |
| `/certificados` e `/certificados/validar/:codigo` | Emissão (PDF/PNG) e validação pública mascarada | Autenticado / Público |
| `/lojinha`, `/lojinha/fardo-de-energetico` e `/lojinha/:slug` | Catálogo, Fardo de Energético 3D, páginas de produto (com OpenGraph dinâmico) e sacola | Público / Autenticado |
| `/clube` e `/clube/cartao` | Assinaturas do Clube CAMBLU e Carteirinha de Estudante digital | Público / Autenticado |
| `/clube/cartao/validar/:uid` | Validação pública em tempo real da Carteirinha (Lei 12.933/2013) | Público |
| `/clube/promocao/:promoId` | Ranking público em tempo real da Promoção por Turma | Público |
| `/transparencia` e `/atas` | Saldo atual, gráficos financeiros, heatmap, movimentações e catálogo público de atas ABNT | Público |
| `/calendario` | Calendário integrado (CAMBLU, ligas e editais) com exportação `.ics` | Público |
| `/editais` | Editais em PDF e links de inscrição | Público |
| `/demandas` e `/demandas/:protocolo` | Abertura e acompanhamento de demandas (conta Google ou anônimo) | Público / Autenticado |
| `/diario-oficial` | Resoluções públicas anonimizadas da ouvidoria | Público |
| `/camblu-mulher` | Página institucional de acolhimento sigiloso | Público |
| `/gestoes` | Histórico de gestões desde 1990 com molduras M3 | Público |
| `/ligas` | Catálogo das 35 ligas acadêmicas com logos oficiais | Público |
| `/secimed` e `/secimed/anais-secimed` | Informações da SECIMED e repositório de Anais (ISSN 3086-612X) | Público |
| `/manual-do-calouro` | Manual interativo do calouro MEDFURB | Público |
| `/perfil` | Cadastro acadêmico, CPF, verificação de matrícula e assinatura do Clube | Autenticado |
| `/privacidade` | Política de Privacidade e conformidade LGPD | Público |

### Painel Administrativo (`/back` — Restrito à Diretoria Autorizada)

| Rota | Módulo |
| :--- | :--- |
| `/back` | Dashboard geral da Lojinha e do Clube |
| `/back/lojinha`, `/estoque`, `/produtos`, `/energeticos`, `/entregas`, `/historico` | Gestão completa da Lojinha, estoque, Fardo 3D, estúdio de IA e entregas |
| `/back/clube` e `/back/clube/planos` | Sócios ativos, métricas por turma, Promoções por Turma e editor de planos |
| `/back/eventos`, `/novo`, `/historico`, `/qr` e `/back/eventos/:eventId/*` | Gestão de eventos, lotes, participantes, certificados e leitor de QR |
| `/back/transparencia` e `/back/transparencia/posts` | Financeiro, sincronização Google Sheets, auditoria IA e lâminas 1080×1350 |
| `/back/atas` | Editor de atas ABNT, chamadas, publicação e certificados de gestão |
| `/back/gestoes` | Gestão de chapas, integrantes, assinaturas, importação em massa e permissões RBAC |
| `/back/editais`, `/anais`, `/ligas`, `/demandas` | Secretaria, ouvidoria, Diário Oficial e cofre CAMBLU Mulher (PIN) |

---

## Desenvolvimento Local

### 1. Frontend (Modo Demonstração ou Firebase real)

O frontend funciona imediatamente em **modo demonstração local** (dados de exemplo mantidos em armazenamento efêmero em memória via `src/lib/ephemeralStore.ts`, sem persistir dados sensíveis em `localStorage`) caso `.env.local` não tenha as credenciais Firebase preenchidas. Para conectar ao projeto Firebase real, preencha `.env.local` com base em [.env.example](.env.example):

```bash
npm install
cp .env.example .env.local
npm run dev
```

### 2. Cloud Functions (`functions/`)

```bash
npm --prefix functions ci
npm --prefix functions run typecheck
npm --prefix functions run build
```

---

## Scripts Disponíveis

| Comando | Ação |
| :--- | :--- |
| `npm run dev` | Servidor de desenvolvimento Vite em `http://localhost:5173` |
| `npm run typecheck` | Verificação de tipos TypeScript do frontend e testes (`tsc --noEmit`) |
| `npm run test` | Execução única da suíte de testes unitários (`vitest run`) |
| `npm run test:watch` | Execução contínua dos testes em modo observação (`vitest`) |
| `npm run build` | Compilação de produção do frontend (`tsc -b tsconfig.build.json && vite build`) |
| `npm run preview` | Pré-visualização local do bundle gerado em `dist/` |
| `npm run upload:ai-refs` | Envia fotos de referência do campus (`assets/ai-ref/`) para `admin/ai-ref/` no Storage |
| `npm run migrate:catalog-storage` | Migra catálogos de Ligas e Gestões passadas do Firestore para JSON no Firebase Storage com backup |
| `npm --prefix functions run typecheck` | Verificação de tipos TypeScript das Cloud Functions |
| `npm --prefix functions run build` | Compilação das Cloud Functions em `functions/lib/` |

---

## Documentação Técnica

- **API Pública do Clube CAMBLU (`GET /api/clube/status`):** [docs/CLUBE_API.md](docs/CLUBE_API.md)
- **Arquitetura de Dados, Regras & Cloud Functions:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- **Referência de Infraestrutura Firebase, Stripe & Vertex AI:** [docs/FIREBASE_SETUP.md](docs/FIREBASE_SETUP.md)
- **Referências Visuais e Documentais (ex-`dev_guidelines/`):** [docs/references/README.md](docs/references/README.md)
- **Guia de Contribuição e Padrões de Código:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Histórico de Alterações:** [CHANGELOG.md](CHANGELOG.md)
- **Código de Conduta:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

---

## Segurança e Privacidade

Consulte [SECURITY.md](SECURITY.md) para detalhes sobre guarda de segredos, RBAC dinâmico da diretoria, isolamento do canal CAMBLU Mulher, regras do Firestore/Storage e conformidade LGPD.

---

## Licença

Distribuído sob a licença **MIT**. Veja [LICENSE](LICENSE) para mais informações.  
Copyright © 2026 Centro Acadêmico de Medicina da FURB (`camblufurb@gmail.com`).
