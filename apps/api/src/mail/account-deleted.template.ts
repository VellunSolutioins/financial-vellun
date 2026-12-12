import { contactFooterHtml, contactFooterText } from './mail-footer';
import { MailMessage } from './mail-transport';
import { escapeHtml, firstName } from './password-reset.template';

export interface AccountDeletedMail {
  /** O endereço da conta, capturado **antes** da exclusão (depois dela não há mais como achá-lo). */
  to: string;
  name: string;
  /** Havia assinatura paga: ela foi cancelada e a cobrança parou. */
  hadSubscription: boolean;
}

/**
 * Confirmação de que a conta foi excluída. É também o aviso para quem **não** a
 * pediu: o texto diz o que fazer, e o contato fica no rodapé.
 */
export function accountDeletedMessage(mail: AccountDeletedMail): MailMessage {
  const name = firstName(mail.name);
  const greeting = name ? `Olá, ${name}.` : 'Olá.';
  const done =
    'A sua conta no Zeloo foi excluída. Apagamos os seus lançamentos, contas, cartões, categorias, contatos e o vínculo do WhatsApp com as conversas, e o acesso foi encerrado.';
  const subscription = mail.hadSubscription
    ? 'A sua assinatura foi cancelada e não haverá novas cobranças.'
    : null;
  const retained =
    'Os registros de cobrança ficam guardados pelo prazo que a lei exige, sem o seu nome, e-mail, documento ou telefone.';
  const warning = 'Se não foi você que pediu a exclusão, escreva para nós agora.';

  const text = [
    greeting,
    '',
    done,
    ...(subscription ? [subscription] : []),
    retained,
    '',
    warning,
    '',
    contactFooterText(),
  ].join('\n');

  const html = `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:24px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;">
      <tr>
        <td style="padding:32px 24px;font-size:16px;line-height:1.5;">
          <p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 16px;">${escapeHtml(done)}</p>${
            subscription
              ? `\n          <p style="margin:0 0 16px;">${escapeHtml(subscription)}</p>`
              : ''
          }
          <p style="margin:0 0 16px;font-size:14px;color:#4b5563;">${escapeHtml(retained)}</p>
          <p style="margin:0;">${escapeHtml(warning)}</p>
          ${contactFooterHtml()}
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { to: mail.to, subject: 'Sua conta no Zeloo foi excluída', text, html };
}
