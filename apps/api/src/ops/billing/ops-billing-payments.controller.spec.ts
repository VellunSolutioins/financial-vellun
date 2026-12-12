import { OpsRole } from '@prisma/client';

import { OPS_ROLES } from '../auth/decorators/ops-roles.decorator';
import { OpsBillingPaymentsController } from './ops-billing-payments.controller';

describe('OpsBillingPaymentsController (papéis)', () => {
  const rolesOf = (handler: (...args: never[]) => unknown) =>
    Reflect.getMetadata(OPS_ROLES, handler) as OpsRole[] | undefined;

  it('estornar é só ops_admin: operator e viewer não', () => {
    expect(rolesOf(OpsBillingPaymentsController.prototype.refund)).toEqual([OpsRole.ops_admin]);
  });

  it('buscar não restringe papel; a regra de dado sensível mora no serviço', () => {
    expect(rolesOf(OpsBillingPaymentsController.prototype.search)).toBeUndefined();
  });

  it('a rota fica fora de ops/payments, que é de eventos de webhook', () => {
    expect(Reflect.getMetadata('path', OpsBillingPaymentsController)).toBe('ops/billing/payments');
  });
});
