# API do Clube CAMBLU (`GET /api/clube/status`)

Documentação técnica destinada a parceiros e integrações de backend (Spaiq, Gorit PRO e ferramentas acadêmicas autorizadas) para verificação de assinatura ativa no **Clube CAMBLU**.

## Visão Geral

- **Endpoint:** `GET /api/clube/status`
- **Base URL (Produção Firebase Hosting):** `https://camblu.org/api/clube/status` (com alias em `https://www.camblu.org/api/clube/status` e `https://camblu.web.app/api/clube/status`)
- **Base URL direta da Cloud Function:** `https://southamerica-east1-camblu.cloudfunctions.net/api/api/clube/status`
- **Autenticação:** Aberta (retorna exclusivamente flags não sensíveis de status da assinatura, sem expor nome, telefone, CPF ou e-mail do aluno).
- **Cache:** responde sempre com `Cache-Control: no-store`.

## Parâmetros de Consulta (Query String)

Informe pelo menos um dos parâmetros abaixo (quando ambos são enviados, `cpf` tem precedência):

| Parâmetro | Tipo | Descrição | Exemplo |
| :--- | :--- | :--- | :--- |
| `cpf` | `string` | CPF válido do estudante (11 dígitos; máscara removida automaticamente e dígitos verificadores validados no servidor) | `?cpf=52998224725` |
| `email` | `string` | E-mail cadastrado da conta Google do estudante (normalizado em minúsculas) | `?email=aluno@furb.br` |

## Resposta (`200 OK`)

```json
{
  "active": true,
  "tier": "raro",
  "tierCode": 2,
  "validUntil": "2027-05-16T12:00:00.000Z"
}
```

### Campos retornados

- `active` (`boolean`): `true` apenas se `membershipActive` estiver ativo e `validUntil` (quando definido) ainda estiver no futuro.
- `tier` (`"none" | "comum" | "raro" | "epico" | "lendario"`): nível vigente da assinatura (`"none"` quando `active === false`).
- `tierCode` (`0 | 1 | 2 | 3 | 4`): código numérico do plano ativo para regras condicionais:
  - `0`: nenhum plano ativo (`none`)
  - `1`: `comum` (Comum)
  - `2`: `raro` (Raro)
  - `3`: `epico` (Épico)
  - `4`: `lendario` (Lendário)
- `validUntil` (`string | null`): data limite em formato ISO 8601 ou `null`.

Quando nenhum usuário corresponde ao CPF/e-mail informado, o endpoint retorna `200 OK` com:

```json
{
  "active": false,
  "tier": "none",
  "tierCode": 0,
  "validUntil": null
}
```

### Erros possíveis

- `400 Bad Request` — nenhum parâmetro informado:
  ```json
  { "error": "Informe cpf ou email na query." }
  ```
- `400 Bad Request` — CPF informado não passa na validação de 11 dígitos / módulo 11:
  ```json
  { "error": "CPF inválido informado na consulta." }
  ```
- `429 Too Many Requests` — limite de requisições por IP excedido (proteção contra abuso/enumeração):
  ```json
  { "error": "Muitas requisições em sequência. Aguarde alguns instantes e tente novamente." }
  ```
- `500 Internal Server Error` — falha inesperada ao consultar o banco:
  ```json
  { "error": "Não foi possível consultar o status da assinatura." }
  ```

## Endpoints Públicos Relacionados do Clube

Além de `/api/clube/status`, a plataforma expõe dois endpoints públicos utilizados pelas telas institucionais:
- `GET /api/clube/cartao/verify?uid=<uid>` — verificação em tempo real da Carteirinha de Estudante digital exibida em `/clube/cartao/validar/:uid`.
- `GET /api/clube/promocao/:id` — ranking agregado de adesões por turma (sem PII) exibido em `/clube/promocao/:promoId`.

## Exemplos de Integração

### cURL

```bash
curl "https://camblu.org/api/clube/status?cpf=52998224725"
```

### JavaScript / TypeScript

```ts
export async function consultarClubeCamblu(cpfOuEmail: string) {
  const param = cpfOuEmail.includes('@')
    ? `email=${encodeURIComponent(cpfOuEmail.trim())}`
    : `cpf=${encodeURIComponent(cpfOuEmail.replace(/\D+/g, ''))}`;

  const res = await fetch(`https://camblu.org/api/clube/status?${param}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as {
    active: boolean;
    tier: 'none' | 'comum' | 'raro' | 'epico' | 'lendario';
    tierCode: 0 | 1 | 2 | 3 | 4;
    validUntil: string | null;
  };
}
```
