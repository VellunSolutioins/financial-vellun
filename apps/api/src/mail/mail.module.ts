import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { LogMailTransport } from './log-mail.transport';
import { CONTACT_EMAIL } from './mail.constants';
import { MAIL_TRANSPORT, MailTransport } from './mail-transport';
import { MailService } from './mail.service';
import { ResendMailTransport } from './resend-mail.transport';

/**
 * Transporte por `MAIL_PROVIDER`: `resend` (exige `RESEND_API_KEY` e
 * `MAIL_FROM`) ou `log` (imprime no console). Configuração errada derruba a API
 * na subida, em vez de perder e-mails em silêncio:
 *
 * - valor desconhecido, ou `resend` sem as chaves;
 * - em produção, `MAIL_PROVIDER` ausente. Lá, `log` só vale escrito de
 *   propósito (um staging sem envio, por exemplo), nunca por omissão.
 *
 * Fora de produção, ausente vira `log`.
 *
 * `MAIL_REPLY_TO` (opcional) é o endereço que recebe a resposta a um e-mail do
 * sistema. Ausente ou vazio, vale o contato oficial (`CONTACT_EMAIL`): o
 * remetente é `nao-responda@`, e uma resposta nunca deve cair numa caixa que
 * ninguém lê. Um valor que não é um e-mail derruba a subida, como as demais
 * configurações de e-mail.
 */
export function createMailTransport(config: ConfigService): MailTransport {
  const production = config.get<string>('NODE_ENV') === 'production';
  const provider = config.get<string>('MAIL_PROVIDER')?.trim().toLowerCase();

  if (!provider) {
    if (production) {
      throw new Error(
        'MAIL_PROVIDER é obrigatório em produção. Use "resend" (ou "log" para não enviar ' +
          'e-mails de propósito).',
      );
    }
    return new LogMailTransport(false);
  }
  if (provider === 'log') {
    return new LogMailTransport(production);
  }
  if (provider === 'resend') {
    const apiKey = config.get<string>('RESEND_API_KEY')?.trim();
    const from = config.get<string>('MAIL_FROM')?.trim();
    if (!apiKey || !from) {
      throw new Error('MAIL_PROVIDER=resend exige RESEND_API_KEY e MAIL_FROM.');
    }
    return new ResendMailTransport(apiKey, from, fetch, resolveReplyTo(config));
  }
  throw new Error(`MAIL_PROVIDER inválido: "${provider}". Use "log" ou "resend".`);
}

/** Endereço simples (`nome@dominio.tld`). Basta para pegar erro de digitação na config. */
const PLAIN_EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function resolveReplyTo(config: ConfigService): string {
  const configured = config.get<string>('MAIL_REPLY_TO')?.trim();
  if (!configured) return CONTACT_EMAIL;
  if (!PLAIN_EMAIL.test(configured)) {
    throw new Error(
      `MAIL_REPLY_TO inválido: "${configured}". Use só o endereço, ex.: contato@zeloo.app.br.`,
    );
  }
  return configured;
}

@Module({
  providers: [
    { provide: MAIL_TRANSPORT, useFactory: createMailTransport, inject: [ConfigService] },
    MailService,
  ],
  exports: [MailService],
})
export class MailModule {}
