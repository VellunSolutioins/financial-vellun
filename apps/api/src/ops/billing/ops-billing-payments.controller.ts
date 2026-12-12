import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { OpsRole } from '@prisma/client';

import { CurrentOperator, CurrentOpsOperator } from '../auth/decorators/current-operator.decorator';
import { OpsRoles } from '../auth/decorators/ops-roles.decorator';
import { OpsAuthGuard } from '../auth/guards/ops-auth.guard';
import { OpsRolesGuard } from '../auth/guards/ops-roles.guard';
import { FailureActionDto } from '../failures/dto/failure-action.dto';
import { Paginated } from '../failures/ops-failures-query.service';
import { SearchBillingPaymentsDto } from './dto/search-billing-payments.dto';
import { OpsBillingPaymentsService, BillingPaymentItem } from './ops-billing-payments.service';
import { OpsBillingRefundService, RefundResult } from './ops-billing-refund.service';

/**
 * Pagamentos (não eventos de webhook: esses ficam em `ops/payments`) e estorno.
 *
 * Ler é para qualquer operador ativo, com a regra de dado sensível dentro do
 * serviço. **Estornar é só `ops_admin`**: é dinheiro saindo e assinatura sendo
 * cancelada.
 */
@ApiExcludeController()
@Controller('ops/billing/payments')
@UseGuards(OpsAuthGuard, OpsRolesGuard)
export class OpsBillingPaymentsController {
  constructor(
    private readonly payments: OpsBillingPaymentsService,
    private readonly refunds: OpsBillingRefundService,
  ) {}

  @Get()
  search(
    @Query() filtros: SearchBillingPaymentsDto,
    @CurrentOperator() operator: CurrentOpsOperator,
  ): Promise<Paginated<BillingPaymentItem>> {
    return this.payments.search(filtros, operator);
  }

  @Post(':id/refund')
  @OpsRoles(OpsRole.ops_admin)
  refund(
    @Param('id') id: string,
    @Body() dto: FailureActionDto,
    @CurrentOperator() operator: CurrentOpsOperator,
  ): Promise<RefundResult> {
    return this.refunds.refund(id, dto.reason, operator);
  }
}
