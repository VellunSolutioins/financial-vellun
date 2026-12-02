import { Prisma } from '@prisma/client';

import { extractHighlights, OpsWhatsappEventsService } from './ops-whatsapp-events.service';

const nameUpdate = {
  display_phone_number: '5519989508042',
  decision: 'REJECTED',
  requested_verified_name: 'Zeloo',
  rejection_reason: 'NAME_NOT_CONSISTENT',
};

const input = {
  eventId: 'evt-1',
  field: 'phone_number_name_update',
  wabaId: 'waba-1',
  value: nameUpdate,
  receivedAt: '2026-12-02T15:00:00.000Z',
  correlationId: 'corr-1',
};

function setup(existing: unknown = null) {
  const prisma = {
    opsWhatsappAccountEvent: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({ id: 'linha-1' }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn().mockImplementation((ops: any[]) => Promise.all(ops)),
  } as any;

  return { service: new OpsWhatsappEventsService(prisma), prisma };
}

describe('extractHighlights', () => {
  it('extrai decisão, nome pedido e motivo da rejeição do nome de exibição', () => {
    expect(extractHighlights(nameUpdate)).toEqual({
      phoneNumber: '5519989508042',
      decision: 'REJECTED',
      requestedName: 'Zeloo',
      rejectionReason: 'NAME_NOT_CONSISTENT',
    });
  });

  it('aceita as variações de nome que a Meta usa entre versões', () => {
    expect(
      extractHighlights({
        phone_number: '5511',
        event: 'FLAGGED',
        requested_name: 'X',
        reason: 'Y',
      }),
    ).toEqual({
      phoneNumber: '5511',
      decision: 'FLAGGED',
      requestedName: 'X',
      rejectionReason: 'Y',
    });
  });

  it('formato desconhecido não quebra: destaques ficam vazios', () => {
    expect(extractHighlights({ decision: 42, outro: { aninhado: true } })).toEqual({
      phoneNumber: null,
      decision: null,
      requestedName: null,
      rejectionReason: null,
    });
  });
});

describe('OpsWhatsappEventsService.record', () => {
  it('grava o evento com os destaques e o value íntegro', async () => {
    const { service, prisma } = setup();

    const resultado = await service.record(input);

    expect(resultado).toEqual({ id: 'linha-1', duplicate: false });
    const [{ data }] = prisma.opsWhatsappAccountEvent.create.mock.calls[0];
    expect(data).toMatchObject({
      eventId: 'evt-1',
      field: 'phone_number_name_update',
      wabaId: 'waba-1',
      decision: 'REJECTED',
      requestedName: 'Zeloo',
      rejectionReason: 'NAME_NOT_CONSISTENT',
      phoneNumber: '5519989508042',
      value: nameUpdate,
      correlationId: 'corr-1',
    });
    expect(data.receivedAt).toEqual(new Date('2026-12-02T15:00:00.000Z'));
  });

  it('reentrega do mesmo eventId não duplica', async () => {
    const { service, prisma } = setup({ id: 'ja-existia' });

    const resultado = await service.record(input);

    expect(resultado).toEqual({ id: 'ja-existia', duplicate: true });
    expect(prisma.opsWhatsappAccountEvent.create).not.toHaveBeenCalled();
  });

  it('corrida entre duas entregas: a que perdeu devolve a linha da outra', async () => {
    const { service, prisma } = setup();
    prisma.opsWhatsappAccountEvent.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'vencedora' });
    prisma.opsWhatsappAccountEvent.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }),
    );

    await expect(service.record(input)).resolves.toEqual({ id: 'vencedora', duplicate: true });
  });
});

describe('OpsWhatsappEventsService.list', () => {
  it('pagina com 10 por padrão, mais recentes primeiro', async () => {
    const { service, prisma } = setup();

    const resultado = await service.list({ page: 2 });

    const [args] = prisma.opsWhatsappAccountEvent.findMany.mock.calls[0];
    expect(args.take).toBe(10);
    expect(args.skip).toBe(10);
    expect(args.orderBy).toEqual({ receivedAt: 'desc' });
    expect(resultado).toMatchObject({ total: 0, page: 2, pageSize: 10 });
  });

  it('filtra por tipo e período', async () => {
    const { service, prisma } = setup();

    await service.list({
      field: 'phone_number_name_update',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T23:59:59.999Z',
    });

    const [args] = prisma.opsWhatsappAccountEvent.findMany.mock.calls[0];
    expect(args.where).toEqual({
      field: 'phone_number_name_update',
      receivedAt: {
        gte: new Date('2026-12-01T00:00:00.000Z'),
        lte: new Date('2026-12-02T23:59:59.999Z'),
      },
    });
  });
});
