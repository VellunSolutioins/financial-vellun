/**
 * Último recurso para um pedido de exclusão de conta que chegou por e-mail de quem não
 * consegue entrar (o caminho normal é "Excluir minha conta", em Minha Conta).
 *
 *   pnpm --filter @financial-vellun/api privacy:delete-account -- --email x@y.com
 *   pnpm --filter @financial-vellun/api privacy:delete-account -- --email x@y.com --confirm
 *
 * Sem `--confirm`, só mostra o que seria apagado. **Confira antes que o pedido veio do
 * e-mail cadastrado.** Roda contra o banco do `DATABASE_URL`: o host é impresso antes.
 * O procedimento está em docs/019-atendimento-contato-e-pedidos-de-titular.md.
 */
import 'reflect-metadata';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import { MetricsService } from '../src/observability/metrics.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AccountDeletionService } from '../src/privacy/account-deletion.service';
import { runDeleteAccount } from '../src/privacy/delete-account.cli';
import { PrivacyCoreModule } from '../src/privacy/privacy-core.module';

/** O `MailService` conta os e-mails enviados; aqui a métrica não vai a lugar nenhum. */
@Global()
@Module({ providers: [MetricsService], exports: [MetricsService] })
class ScriptMetricsModule {}

/** Só o necessário: sem controllers, sem crons, sem filas, sem Redis. */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    ScriptMetricsModule,
    PrivacyCoreModule,
  ],
})
class DeleteAccountScriptModule {}

/** Host e banco do `DATABASE_URL`, sem usuário nem senha: para conferir o alvo. */
function target(): string {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');
    return `${url.hostname}:${url.port || '5432'}${url.pathname}`;
  } catch {
    return '(DATABASE_URL ausente ou inválida)';
  }
}

async function main(): Promise<number> {
  console.log(`Banco: ${target()}`);
  const app = await NestFactory.createApplicationContext(DeleteAccountScriptModule, {
    logger: ['error', 'warn', 'log'],
  });
  try {
    return await runDeleteAccount(process.argv.slice(2), {
      prisma: app.get(PrismaService),
      deletion: app.get(AccountDeletionService),
      log: (line) => console.log(line),
    });
  } finally {
    await app.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
