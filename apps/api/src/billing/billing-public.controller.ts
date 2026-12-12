import { Controller, Get, Header } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { BillingService, PublicPlanView } from './billing.service';

/**
 * Dados de billing que a página pública (Termos de Serviço) precisa ler.
 *
 * **Sem `JwtAuthGuard`, de propósito:** quem lê os Termos pode nem ter conta. É
 * por isso que fica fora do `BillingController`, que exige login na classe
 * inteira. Só expõe o que já é público na tela de contratação, e o rate limit
 * global (`AppThrottlerGuard`, por IP) vale como em qualquer rota.
 */
@ApiTags('billing')
@Controller('billing')
export class BillingPublicController {
  constructor(private readonly billingService: BillingService) {}

  /** Planos à venda, para os Termos mostrarem o preço que o sistema de fato cobra. */
  @Get('public-plans')
  // Cinco minutos: o preço muda raramente, e a página que o lê já guarda a sua
  // própria cópia por mais tempo.
  @Header('Cache-Control', 'public, max-age=300')
  listPublicPlans(): Promise<PublicPlanView[]> {
    return this.billingService.listPublicPlans();
  }
}
