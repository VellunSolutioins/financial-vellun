import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { BillingModule } from '../billing/billing.module';
import { MailModule } from '../mail/mail.module';

import { OpsBillingPaymentsController } from './billing/ops-billing-payments.controller';
import { OpsBillingPaymentsService } from './billing/ops-billing-payments.service';
import { OpsBillingRefundService } from './billing/ops-billing-refund.service';
import { OpsAuditController } from './audit/ops-audit.controller';
import { OpsAuditQueryService } from './audit/ops-audit-query.service';
import { OpsAuditService } from './audit/ops-audit.service';
import { GithubOAuthClient } from './auth/github-oauth.client';
import { OpsAuthController } from './auth/ops-auth.controller';
import { OpsAuthService } from './auth/ops-auth.service';
import { OpsSessionService } from './auth/ops-session.service';
import { OpsAuthGuard } from './auth/guards/ops-auth.guard';
import { OpsExemptionsController } from './exemptions/ops-exemptions.controller';
import { OpsExemptionsService } from './exemptions/ops-exemptions.service';
import { OpsRolesGuard } from './auth/guards/ops-roles.guard';
import { AgentReprocessClient } from './failures/agent-reprocess.client';
import { FailureRetentionService } from './failures/failure-retention.service';
import { OpsFailuresController } from './failures/ops-failures.controller';
import { OpsFailuresInternalController } from './failures/ops-failures-internal.controller';
import { OpsFailedMessagesService } from './failures/ops-failed-messages.service';
import { OpsFailuresActionsService } from './failures/ops-failures-actions.service';
import { OpsFailuresQueryService } from './failures/ops-failures-query.service';
import { ReprocessReconciliationService } from './failures/reprocess-reconciliation.service';
import { OpsFeatureFlagsController } from './feature-flags/ops-feature-flags.controller';
import { OpsFeatureFlagsService } from './feature-flags/ops-feature-flags.service';
import { OpsGrafanaService } from './grafana/ops-grafana.service';
import { OpsOperatorsController } from './operators/ops-operators.controller';
import { OpsOperatorsService } from './operators/ops-operators.service';
import { OpsOverviewController } from './overview/ops-overview.controller';
import { OpsOverviewService } from './overview/ops-overview.service';
import { OpsPaymentsActionsService } from './payments/ops-payments-actions.service';
import { OpsPaymentsController } from './payments/ops-payments.controller';
import { OpsPaymentsQueryService } from './payments/ops-payments-query.service';
import { OpsPlansController } from './plans/ops-plans.controller';
import { OpsPlansService } from './plans/ops-plans.service';
import { OpsWhatsappEventsController } from './whatsapp-events/ops-whatsapp-events.controller';
import { OpsWhatsappEventsInternalController } from './whatsapp-events/ops-whatsapp-events-internal.controller';
import { OpsWhatsappEventsService } from './whatsapp-events/ops-whatsapp-events.service';

/**
 * Área de operações: identidade própria (GitHub OAuth + organização), papéis e
 * trilha de auditoria.
 *
 * O módulo **não** importa `AuthModule`. Isso é intencional e estrutural: não
 * existe caminho de código entre a identidade do cliente (`users`) e a do
 * operador (`ops_operators`), então nenhum usuário do produto vira operador por
 * um bug de autorização.
 */
@Module({
  // `BillingModule` entra pelo `WebhookProcessor`, nao por identidade — a
  // separacao que o modulo protege e entre `users` e `ops_operators`, e ela
  // continua de pe: nada aqui importa `AuthModule`.
  imports: [JwtModule.register({}), BillingModule, MailModule],
  controllers: [
    OpsAuthController,
    OpsOperatorsController,
    OpsFailuresController,
    OpsFailuresInternalController,
    OpsOverviewController,
    OpsPaymentsController,
    OpsBillingPaymentsController,
    OpsAuditController,
    OpsFeatureFlagsController,
    OpsPlansController,
    OpsExemptionsController,
    OpsWhatsappEventsController,
    OpsWhatsappEventsInternalController,
  ],
  providers: [
    OpsAuthService,
    OpsSessionService,
    GithubOAuthClient,
    OpsAuditService,
    OpsAuthGuard,
    OpsRolesGuard,
    OpsOperatorsService,
    OpsBillingPaymentsService,
    OpsBillingRefundService,
    OpsFailedMessagesService,
    OpsFailuresQueryService,
    OpsFailuresActionsService,
    AgentReprocessClient,
    FailureRetentionService,
    ReprocessReconciliationService,
    OpsOverviewService,
    OpsGrafanaService,
    OpsPaymentsQueryService,
    OpsPaymentsActionsService,
    OpsAuditQueryService,
    OpsFeatureFlagsService,
    OpsPlansService,
    OpsExemptionsService,
    OpsWhatsappEventsService,
  ],
  exports: [
    OpsAuditService,
    OpsAuthGuard,
    OpsRolesGuard,
    OpsSessionService,
    OpsFailedMessagesService,
    OpsFailuresQueryService,
  ],
})
export class OpsModule {}
