import { NotFoundException } from '@nestjs/common';

import { AccountDeletionService } from './account-deletion.service';
import { PrismaService } from '../prisma/prisma.service';

export interface DeleteAccountArgs {
  email: string;
  confirm: boolean;
  requestedBy: string;
}

/**
 * `--email x [--confirm] [--requested-by nome]`. Sem `--confirm` só mostra o que seria
 * apagado. Devolve `null` com a mensagem de uso quando falta o e-mail.
 */
export function parseArgs(argv: string[]): DeleteAccountArgs | { error: string } {
  let email = '';
  let requestedBy = 'operador';
  let confirm = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--confirm') confirm = true;
    else if (arg === '--email') email = (argv[(i += 1)] ?? '').trim();
    else if (arg === '--requested-by') requestedBy = (argv[(i += 1)] ?? '').trim() || requestedBy;
    else if (arg.startsWith('--email=')) email = arg.slice('--email='.length).trim();
    else if (arg.startsWith('--requested-by='))
      requestedBy = arg.slice('--requested-by='.length).trim() || requestedBy;
    else if (arg !== '--') return { error: `Argumento desconhecido: ${arg}` };
  }
  if (!email) {
    return {
      error:
        'Uso: privacy:delete-account -- --email <e-mail da conta> [--confirm] [--requested-by <nome>]',
    };
  }
  return { email, confirm, requestedBy };
}

export interface CliDeps {
  prisma: Pick<PrismaService, 'user'>;
  deletion: Pick<AccountDeletionService, 'preview' | 'execute'>;
  log: (line: string) => void;
}

/**
 * Último recurso para um pedido de exclusão que chegou por e-mail de quem não consegue
 * entrar. **Só roda depois de conferir que o pedido veio do e-mail cadastrado.** Por
 * padrão só mostra o `preview`; `--confirm` executa. Devolve o código de saída.
 */
export async function runDeleteAccount(argv: string[], deps: CliDeps): Promise<number> {
  const args = parseArgs(argv);
  if ('error' in args) {
    deps.log(args.error);
    return 2;
  }

  // E-mail exato (sem diferenciar maiúsculas): nunca "parecido".
  const user = await deps.prisma.user.findFirst({
    where: { email: { equals: args.email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!user) {
    deps.log('Nenhuma conta com esse e-mail.');
    return 1;
  }

  const preview = await deps.deletion.preview(user.id);
  deps.log('Isto seria excluído (contagens, sem dado pessoal):');
  deps.log(JSON.stringify(preview, null, 2));

  if (!args.confirm) {
    deps.log('Nada foi alterado. Para excluir de verdade, repita o comando com --confirm.');
    return 0;
  }

  try {
    const result = await deps.deletion.execute(user.id, {
      requestedBy: `script:${args.requestedBy}`,
    });
    deps.log('Conta excluída:');
    deps.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof NotFoundException) {
      deps.log('A conta já tinha sido excluída.');
      return 1;
    }
    deps.log(`Falhou, nada foi excluído por completo: ${(error as Error).message}`);
    return 1;
  }
}
