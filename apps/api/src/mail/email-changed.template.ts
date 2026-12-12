import { contactFooterHtml, contactFooterText } from './mail-footer';
import { MailMessage } from './mail-transport';
import { escapeHtml, firstName } from './password-reset.template';

export interface EmailChangedMail {
  /** O endereço **antigo**: é o dono dele quem precisa saber da troca. */
  to: string;
  name: string;
  /** O endereço novo, já mascarado (`n***@example.com`). */
  newEmailMasked: string;
  changedAt: Date;
  /** Link "Não fui eu", de uso único. */
  revertUrl: string;
  revertValidDays: number;
}

const WHEN = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'long',
  timeStyle: 'short',
});

/**
 * Aviso ao endereço antigo de que o e-mail da conta mudou. Depois da troca, o
 * "Esqueci minha senha" manda o link para o endereço novo; se a troca foi de um
 * invasor, o link "Não fui eu" é o único caminho de volta.
 */
export function emailChangedMessage(mail: EmailChangedMail): MailMessage {
  const name = firstName(mail.name);
  const greeting = name ? `Olá, ${name}!` : 'Olá!';
  const when = `${WHEN.format(mail.changedAt)} (horário de Brasília)`;
  const changed = `O e-mail da sua conta no Zeloo foi trocado para ${mail.newEmailMasked} em ${when}.`;
  const from = 'A partir de agora, os avisos da conta vão para o endereço novo.';
  const revert = `Se não foi você, use o link abaixo em até ${mail.revertValidDays} dias. Ele devolve a conta para este e-mail, pede uma senha nova e desconecta todos os aparelhos.`;

  const text = [
    greeting,
    '',
    changed,
    from,
    '',
    'Se foi você, não precisa fazer nada.',
    '',
    revert,
    mail.revertUrl,
    '',
    contactFooterText(),
  ].join('\n');

  const revertUrl = escapeHtml(mail.revertUrl);
  const html = `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;padding:24px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;">
      <tr>
        <td style="padding:32px 24px;font-size:16px;line-height:1.5;">
          <p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>
          <p style="margin:0 0 16px;">${escapeHtml(changed)}</p>
          <p style="margin:0 0 24px;font-size:14px;color:#4b5563;">${escapeHtml(from)}</p>
          <p style="margin:0 0 16px;">Se foi você, não precisa fazer nada. ${escapeHtml(revert)}</p>
          <p style="margin:0;">
            <a href="${revertUrl}" style="display:inline-block;padding:14px 24px;border-radius:10px;background:#111827;color:#ffffff;text-decoration:none;font-weight:bold;">Não fui eu</a>
          </p>
          ${contactFooterHtml()}
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { to: mail.to, subject: 'O e-mail da sua conta foi trocado — Zeloo', text, html };
}
