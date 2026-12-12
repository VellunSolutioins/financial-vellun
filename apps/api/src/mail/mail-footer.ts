import { CONTACT_EMAIL } from './mail.constants';

/**
 * Rodapé comum dos e-mails do sistema. O remetente é `nao-responda@`, mas quem
 * está com dúvida (ou não reconhece um aviso de segurança) precisa de um lugar
 * para onde ir: este é o caminho, e o `Reply-To` leva ao mesmo endereço.
 */
export function contactFooterText(): string {
  return `Dúvidas? Escreva para ${CONTACT_EMAIL}.`;
}

/** Mesmo rodapé em HTML, para ficar dentro da célula do e-mail, depois do conteúdo. */
export function contactFooterHtml(): string {
  return `<p style="margin:24px 0 0;font-size:13px;color:#6b7280;">Dúvidas? Escreva para <a href="mailto:${CONTACT_EMAIL}" style="color:#111827;">${CONTACT_EMAIL}</a>.</p>`;
}
