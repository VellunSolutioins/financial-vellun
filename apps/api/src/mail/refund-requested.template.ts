import { contactFooterHtml, contactFooterText } from './mail-footer';
import { MailMessage } from './mail-transport';
import { escapeHtml, firstName } from './password-reset.template';

export interface RefundRequestedMail {
  to: string;
  name: string;
  /** Valor do pagamento estornado, já com duas casas e ponto decimal (`"49.90"`). */
  amount: string;
  paidAt: Date | null;
  /**
   * O estorno vai cancelar a assinatura quando concluir (é o pagamento mais
   * recente dela). Em estorno de cobrança antiga ou duplicada, não cancela, e o
   * e-mail não deve prometer o contrário.
   */
  cancelsSubscription: boolean;
}

const DATE = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'long' });

function brl(amount: string): string {
  return Number(amount).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Aviso de que o reembolso foi pedido. Honesto sobre o que ainda não aconteceu:
 * o estorno só conta quando o cartão o conclui, e até lá nada mudou na conta.
 */
export function refundRequestedMessage(mail: RefundRequestedMail): MailMessage {
  const name = firstName(mail.name);
  const greeting = name ? `Olá, ${name}!` : 'Olá!';
  const paid = mail.paidAt ? ` feito em ${DATE.format(mail.paidAt)}` : '';
  const requested = `Pedimos o reembolso de ${brl(mail.amount)} do pagamento${paid} no Zeloo.`;
  const how =
    'O valor volta para o mesmo cartão. O prazo para aparecer na fatura depende do banco e da operadora do cartão, e costuma levar alguns dias.';
  const access = mail.cancelsSubscription
    ? 'Até o estorno ser concluído, a sua conta continua funcionando. Quando ele for concluído, a assinatura é cancelada e o acesso termina.'
    : 'A sua assinatura continua ativa.';

  const text = [greeting, '', requested, how, '', access, '', contactFooterText()].join('\n');

  const html = `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:24px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;">
      <tr>
        <td style="padding:32px 24px;font-size:16px;line-height:1.5;">
          <p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 16px;">${escapeHtml(requested)}</p>
          <p style="margin:0 0 16px;font-size:14px;color:#4b5563;">${escapeHtml(how)}</p>
          <p style="margin:0;">${escapeHtml(access)}</p>
          ${contactFooterHtml()}
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { to: mail.to, subject: 'Pedimos o seu reembolso — Zeloo', text, html };
}
