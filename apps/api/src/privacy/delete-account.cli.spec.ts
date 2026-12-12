import { NotFoundException } from '@nestjs/common';

import { parseArgs, runDeleteAccount } from './delete-account.cli';

describe('parseArgs', () => {
  it('lê o e-mail, sem confirmar por padrão', () => {
    expect(parseArgs(['--', '--email', 'a@b.com'])).toEqual({
      email: 'a@b.com',
      confirm: false,
      requestedBy: 'operador',
    });
  });

  it('aceita --confirm, --requested-by e a forma com "="', () => {
    expect(parseArgs(['--email=a@b.com', '--confirm', '--requested-by=Maria'])).toEqual({
      email: 'a@b.com',
      confirm: true,
      requestedBy: 'Maria',
    });
  });

  it('sem e-mail ou com argumento desconhecido, devolve erro', () => {
    expect(parseArgs([])).toHaveProperty('error');
    expect(parseArgs(['--email', 'a@b.com', '--tudo'])).toEqual({
      error: 'Argumento desconhecido: --tudo',
    });
  });
});

describe('runDeleteAccount', () => {
  function build(found: { id: string } | null = { id: 'u1' }) {
    const lines: string[] = [];
    const deps = {
      prisma: { user: { findFirst: jest.fn().mockResolvedValue(found) } } as any,
      deletion: {
        preview: jest.fn().mockResolvedValue({ willDelete: { accounts: 1 } }),
        execute: jest.fn().mockResolvedValue({ userId: 'u1', emailSent: true }),
      },
      log: (line: string) => lines.push(line),
    };
    return { deps, lines };
  }

  it('sem --confirm só mostra o preview e não executa', async () => {
    const { deps, lines } = build();
    expect(await runDeleteAccount(['--email', 'a@b.com'], deps)).toBe(0);
    expect(deps.deletion.preview).toHaveBeenCalledWith('u1');
    expect(deps.deletion.execute).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('Nada foi alterado');
  });

  it('com --confirm executa, registrando quem pediu como script', async () => {
    const { deps } = build();
    expect(
      await runDeleteAccount(['--email', 'a@b.com', '--confirm', '--requested-by', 'Ana'], deps),
    ).toBe(0);
    expect(deps.deletion.execute).toHaveBeenCalledWith('u1', { requestedBy: 'script:Ana' });
  });

  it('procura o e-mail exato, sem diferenciar maiúsculas', async () => {
    const { deps } = build();
    await runDeleteAccount(['--email', 'A@B.com'], deps);
    expect(deps.prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'A@B.com', mode: 'insensitive' } },
      select: { id: true },
    });
  });

  it('conta inexistente: não faz nada e sai com erro', async () => {
    const { deps } = build(null);
    expect(await runDeleteAccount(['--email', 'x@y.com', '--confirm'], deps)).toBe(1);
    expect(deps.deletion.preview).not.toHaveBeenCalled();
    expect(deps.deletion.execute).not.toHaveBeenCalled();
  });

  it('falha na exclusão: sai com erro e mostra o motivo', async () => {
    const { deps, lines } = build();
    deps.deletion.execute.mockRejectedValue(new Error('Asaas fora do ar'));
    expect(await runDeleteAccount(['--email', 'a@b.com', '--confirm'], deps)).toBe(1);
    expect(lines.join('\n')).toContain('Asaas fora do ar');
  });

  it('conta já excluída entre o preview e a execução', async () => {
    const { deps, lines } = build();
    deps.deletion.execute.mockRejectedValue(new NotFoundException());
    expect(await runDeleteAccount(['--email', 'a@b.com', '--confirm'], deps)).toBe(1);
    expect(lines.join('\n')).toContain('já tinha sido excluída');
  });

  it('sem e-mail: mostra o uso e sai com 2', async () => {
    const { deps, lines } = build();
    expect(await runDeleteAccount([], deps)).toBe(2);
    expect(lines[0]).toContain('Uso:');
  });
});
