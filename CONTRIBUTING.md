# Guia de Contribuição — CAMBLU

Obrigado pelo interesse em contribuir com o portal oficial do **Centro Acadêmico de Medicina de Blumenau (CAMBLU - FURB)**!

## Princípios do Projeto

1. **Identidade Visual & Material Design 3:**
   - Utilize **Material Design 3 / Material You Expressive** com a paleta institucional (`#0f3325`, `#166547`, `#edd16e`, `#f1de97`) e azul de destaque `#3b82f7` nos controles interativos definidos nos tokens.
   - Tipografia obrigatória: **Roboto Flex** (e **Climate Crisis** nos títulos de destaque definidos pelo design system).
   - **Sem emojis Unicode na interface:** utilize exclusivamente **Material Symbols** (`<Icon name="..." />`) ou vetores SVG semânticos.
   - Toda animação de entrada e saída deve usar propriedades compositadas em GPU (`transform`, `opacity`) e respeitar `@media (prefers-reduced-motion: reduce)`.
   - Referências visuais e modelos oficiais de documentos ficam em [docs/references/](docs/references/README.md).
2. **Acessibilidade & Qualidade Web:**
   - HTML semântico (`<header>`, `<nav>`, `<main>`, `<footer>`, `<dialog>` nativo sem `backdrop-filter: blur`).
   - Contraste mínimo WCAG AA (4,5:1 para texto normal, 3:1 para elementos gráficos/foco).
   - Foco visível com `:focus-visible` e alvos clicáveis mínimos de `24×24 px` (recomendado `44×44 px`).
3. **Idioma, Comentários & JSDoc:**
   - Toda a interface (`src/i18n/i18n.ts`) e os **comentários / JSDoc no código** adotam exclusivamente o **Português do Brasil (`pt-BR`)**.
   - Escreva comentários concisos explicando o **porquê** de regras de negócio, invariantes de segurança ou decisões não óbvias; evite numerações de tarefas/prompts (`Item X.Y`), nomes legados internos ou referências informais.
   - Nunca exponha nomes internos de modelos de IA em rótulos ou mensagens visíveis ao usuário final.
4. **Arquitetura Modular:**
   - Mantenha folhas de estilo separadas por domínio em `src/styles/` e extraia diálogos, formulários complexos e routers de API em módulos coesos em vez de concentrar tudo em um único arquivo.
5. **Segurança (Regra Crítica):**
   - **Nunca** faça commit de arquivos `.env*`, chaves secretas do Stripe (`rk_live_*`, `sk_*`, `whsec_*`), senhas SMTP ou credenciais de serviço.

## Fluxo de Trabalho

1. Crie uma branch descritiva a partir da `main` (ex.: `feat/eventos-cupom`, `fix/validacao-cpf`).
2. Rode as verificações de frontend e Cloud Functions antes de abrir PR ou commitar:
   ```bash
   npm run typecheck
   npm --prefix functions run typecheck
   npm run test
   npm run build
   npm --prefix functions run build
   ```
3. Use mensagens de commit claras seguindo Conventional Commits (`feat:`, `fix:`, `docs:`, `style:`, `refactor:`, `test:`, `chore:`).
4. Garanta que não haja regressões visuais no modo claro em desktop e mobile (`360px` a `1440px`) e valide sempre em `localhost` antes de publicar.
