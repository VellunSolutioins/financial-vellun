import type { BILLING_POLICY } from '@financial-vellun/shared';

/**
 * Anos que o registro de cobrança anônimo fica guardado, contados do **último
 * evento de cobrança** (não da exclusão da conta). **Provisório** (ver `BILLING_POLICY.billingRetentionYears`): a API não
 * importa valores do pacote `shared`, só tipos, então repete o número e o amarra
 * por tipo. Mudar um lado sem o outro faz o projeto deixar de compilar.
 */
export const BILLING_RETENTION_YEARS: (typeof BILLING_POLICY)['billingRetentionYears'] = 5;
