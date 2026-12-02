import type { RefObject } from 'react';
import type { DemandStatus } from '../../../types/domain';

export type AdminActionMode = 'event' | 'finalize';

export function renderWithRedactedPills(text: string) {
  const parts = text.split(/(\[REDACTED\])/g);
  return parts.map((part, idx) =>
    part === '[REDACTED]' ? (
      <span key={idx} className="camblu-redacted-pill">
        [REDACTED]
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function applyRedactedSelection(
  targets: Array<{
    ref: RefObject<HTMLTextAreaElement | null>;
    value: string;
    setter: (next: string) => void;
  }>,
  notify: (msg: string, tone?: 'success' | 'info' | 'error') => void,
) {
  const matched = targets.find((t) => {
    const el = t.ref.current;
    return Boolean(el && (el.selectionStart ?? 0) !== (el.selectionEnd ?? 0));
  });
  if (!matched || !matched.ref.current) {
    notify('Selecione um nome ou trecho em um dos campos de texto para aplicar [REDACTED].', 'info');
    return;
  }
  const el = matched.ref.current;
  const start = el.selectionStart ?? matched.value.length;
  const end = el.selectionEnd ?? matched.value.length;
  const next = `${matched.value.slice(0, start)}[REDACTED]${matched.value.slice(end)}`;
  matched.setter(next);
  window.requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(start + '[REDACTED]'.length, start + '[REDACTED]'.length);
  });
}

export const ACTION_MODES: ReadonlyArray<{ id: AdminActionMode; label: string; icon: string }> = [
  { id: 'event', label: 'Novo Evento', icon: 'post_add' },
  { id: 'finalize', label: 'Finalizar Protocolo', icon: 'task_alt' },
];

export const QUICK_EVENT_PRESETS: ReadonlyArray<{
  title: string;
  message: string;
  status: DemandStatus;
  requestResponse?: boolean;
}> = [
  {
    title: 'Confirmar recebimento',
    message:
      'Sua demanda foi recebida e lida pela gestão do CAMBLU. Ela já está na fila de atendimento e receberá novas atualizações em breve.',
    status: 'recebida',
  },
  {
    title: 'Em análise pela diretoria',
    message:
      'As informações e manifestações registradas nos eventos anteriores deste processo estão em debate interno pela Diretoria de Assuntos Acadêmicos do CAMBLU para definição dos próximos encaminhamentos.',
    status: 'em_analise',
  },
  {
    title: 'Pautado na reunião semanal do CAMBLU',
    message:
      'Sua demanda foi incluída na pauta da próxima reunião semanal da diretoria do CAMBLU para deliberação conjunta e definição das providências necessárias.',
    status: 'em_analise',
  },
  {
    title: 'Encaminhado à coordenação do curso',
    message:
      'O assunto foi formalmente encaminhado à Coordenação do Curso / Departamento de Medicina da FURB. Aguardamos o retorno oficial para dar sequência ao atendimento.',
    status: 'em_analise',
  },
  {
    title: 'Encaminhado à instâncias superiores',
    message:
      'Sua demanda foi encaminhada para a instância imediatamente superior às debatidas anteriormente e mais adequada ao seu caso (CITAR INSTITUIÇÃO). Estamos no aguardo de respostas.',
    status: 'em_analise',
  },
  {
    title: 'Retorno recebido',
    message:
      'Recebemos o retorno do (INSTITUIÇÃO) sobre esta demanda:\n\nRESPOSTA RECEBIDA\n\nEstamos avaliando os próximos passos para concluir o atendimento.',
    status: 'em_analise',
  },
  {
    title: 'Solicitar mais informações',
    message:
      'Para darmos continuidade ao atendimento desta demanda, precisamos de algumas informações ou documentos complementares. Por favor, responda a este protocolo anexando ou detalhando os itens solicitados.',
    status: 'aguardando_usuario',
    requestResponse: true,
  },
];
