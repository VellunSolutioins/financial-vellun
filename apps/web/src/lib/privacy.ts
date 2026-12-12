import { apiClient } from '@/lib/api-client';

/** O que "Excluir minha conta" apagaria (`GET /privacy/account/preview`): só contagens. */
export interface AccountDeletionPreview {
  willDelete: {
    accounts: number;
    creditCards: number;
    transactions: number;
    categories: number;
    contacts: number;
    notes: number;
    sessions: number;
  };
  whatsapp: {
    contacts: number;
    conversations: number;
    messages: number;
    failedMessages: number;
  };
  retained: { subscriptions: number; payments: number; webhookEvents: number };
  provider: { liveSubscriptions: number; customers: number };
}

export async function getDeletionPreview(): Promise<AccountDeletionPreview> {
  return apiClient.get<AccountDeletionPreview>('/privacy/account/preview');
}

/** Apaga a conta de quem está logado. A senha errada volta como erro 403. */
export async function deleteAccount(password: string): Promise<void> {
  await apiClient.post('/privacy/account/delete', { password });
}

/** Nome do arquivo baixado, com o dia (em Brasília) para não sobrescrever o anterior. */
export function exportFileName(now: Date = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return `zeloo-meus-dados-${day}.json`;
}

/** Baixa os dados do titular em JSON, pelo navegador. */
export async function downloadMyData(): Promise<void> {
  const data = await apiClient.get<unknown>('/privacy/export');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = exportFileName();
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
