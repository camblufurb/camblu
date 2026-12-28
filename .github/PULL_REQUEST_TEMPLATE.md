## Resumo

<!-- Descreva brevemente o que foi alterado e o motivo. -->

## Tipo de Alteração

- [ ] Correção de bug (`fix`)
- [ ] Nova funcionalidade (`feat`)
- [ ] Segurança / endurecimento (`security`)
- [ ] Refatoração / melhoria de código (`refactor`)
- [ ] Documentação (`docs`)
- [ ] Infraestrutura / CI / dependências (`chore`)

## Checklist de Qualidade e Segurança

- [ ] `npm run typecheck` passa sem erros
- [ ] `npm --prefix functions run typecheck` passa sem erros
- [ ] `npm run test` passa sem falhas
- [ ] `npm run build` e `npm --prefix functions run build` compilam sem erros
- [ ] Nenhum segredo, chave privada (`rk_live_*`, `whsec_*`, `RESEND_API_KEY`, `SMTP_PASS`) ou dado pessoal real foi incluído
- [ ] Se houve alteração em regras ou permissões, revisei `firestore.rules` e/ou `storage.rules`
- [ ] Se houve alteração de rotas, scripts ou arquitetura, atualizei a documentação (`README.md`, `docs/`, `CHANGELOG.md`)

## Evidências / Testes Locais

<!-- Descreva como testou localmente (ex.: rotas verificadas em localhost, capturas de tela se houver mudança de UI). -->
