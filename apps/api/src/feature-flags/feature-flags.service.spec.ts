import { FeatureFlagsService } from './feature-flags.service';

function setup(rows: { key: string; enabled: boolean }[]) {
  const prisma = {
    featureFlag: {
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest
        .fn()
        .mockImplementation(({ where }: any) =>
          Promise.resolve(rows.find((row) => row.key === where.key) ?? null),
        ),
    },
  } as any;
  return new FeatureFlagsService(prisma);
}

describe('FeatureFlagsService', () => {
  it('usa o default do catálogo quando ninguém mexeu na flag', async () => {
    // Sem linha no banco é o estado de todo deploy novo: nada pode sumir do app só por subir a versão.
    const service = setup([]);
    await expect(service.getAll()).resolves.toEqual({
      agenda: true,
      notes: true,
      whatsapp_summary: false,
      whatsapp_payments: false,
      whatsapp_edit: false,
      whatsapp_receipts: false,
    });
    await expect(service.isEnabled('notes')).resolves.toBe(true);
  });

  it('a linha do banco vale mais que o default', async () => {
    const service = setup([{ key: 'notes', enabled: false }]);
    await expect(service.getAll()).resolves.toEqual({
      agenda: true,
      notes: false,
      whatsapp_summary: false,
      whatsapp_payments: false,
      whatsapp_edit: false,
      whatsapp_receipts: false,
    });
    await expect(service.isEnabled('notes')).resolves.toBe(false);
    await expect(service.isEnabled('agenda')).resolves.toBe(true);
  });

  it('o mapa público traz só as flags liberadas para as páginas sem login', async () => {
    // Recursos não lançados (agenda, notas, resumo...) não podem aparecer para anônimos.
    const service = setup([
      { key: 'whatsapp_edit', enabled: true },
      { key: 'notes', enabled: false },
    ]);
    await expect(service.getPublic()).resolves.toEqual({ whatsapp_edit: true });
  });

  it('o mapa público usa o default do catálogo sem linha no banco', async () => {
    const service = setup([]);
    await expect(service.getPublic()).resolves.toEqual({ whatsapp_edit: false });
  });

  it('ignora linha de flag que saiu do catálogo', async () => {
    // Remover uma flag do código não pode vazar uma chave desconhecida para o app.
    const service = setup([{ key: 'legada', enabled: false }]);
    await expect(service.getAll()).resolves.toEqual({
      agenda: true,
      notes: true,
      whatsapp_summary: false,
      whatsapp_payments: false,
      whatsapp_edit: false,
      whatsapp_receipts: false,
    });
  });
});
