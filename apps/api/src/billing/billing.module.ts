import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { MailModule } from '../mail/mail.module';

import { BillingController } from './billing.controller';
import { BillingPublicController } from './billing-public.controller';
import { BillingService } from './billing.service';
import { BillingWebhookController } from './billing-webhook.controller';
import { ReconciliationService } from './reconciliation.service';
import { RefundFollowUpService } from './refund-follow-up.service';
import { ActiveSubscriptionGuard } from './guards/active-subscription.guard';
import { AsaasPaymentProvider } from './providers/asaas/asaas-payment.provider';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider.interface';
import { ChargeSyncService } from './services/charge-sync.service';
import { CustomerRefundService } from './services/customer-refund.service';
import { PaymentService } from './services/payment.service';
import { SubscriptionAccessService } from './services/subscription-access.service';
import { SubscriptionAuditService } from './services/subscription-audit.service';
import { SubscriptionStateService } from './services/subscription-state.service';
import { SubscriptionService } from './services/subscription.service';
import { WebhookEventService } from './webhook/webhook-event.service';
import { WebhookRetryService } from './webhook/webhook-retry.service';
import { WebhookProcessor } from './webhook/webhook.processor';

/**
 * Módulo de billing. O PAYMENT_PROVIDER é o adapter do PSP escolhido em
 * `PAYMENT_PROVIDER` (hoje só o Asaas), único autorizado a falar com o PSP.
 */
@Module({
  imports: [MailModule],
  controllers: [BillingController, BillingPublicController, BillingWebhookController],
  providers: [
    BillingService,
    SubscriptionStateService,
    SubscriptionAccessService,
    SubscriptionAuditService,
    SubscriptionService,
    PaymentService,
    ChargeSyncService,
    CustomerRefundService,
    WebhookEventService,
    WebhookProcessor,
    WebhookRetryService,
    ReconciliationService,
    RefundFollowUpService,
    ActiveSubscriptionGuard,
    AsaasPaymentProvider,
    {
      provide: PAYMENT_PROVIDER,
      inject: [ConfigService, AsaasPaymentProvider],
      useFactory: (config: ConfigService, asaas: AsaasPaymentProvider): PaymentProvider => {
        // Um adapter por PSP suportado. Trocar de PSP é escrever outro adapter,
        // registrá-lo aqui e mudar `PAYMENT_PROVIDER`.
        const adapters: Record<string, PaymentProvider> = { [asaas.name]: asaas };
        const chosen = config.get<string>('PAYMENT_PROVIDER') ?? 'asaas';
        const adapter = adapters[chosen];
        if (!adapter) {
          throw new Error(
            `PAYMENT_PROVIDER=${chosen} não é suportado (disponíveis: ${Object.keys(adapters).join(', ')})`,
          );
        }
        return adapter;
      },
    },
  ],
  exports: [
    SubscriptionStateService,
    SubscriptionAccessService,
    SubscriptionAuditService,
    SubscriptionService,
    ActiveSubscriptionGuard,
    PAYMENT_PROVIDER,
    // A tela de estorno do /ops diz se o estorno vai cancelar a assinatura, e
    // a resposta e a mesma que o webhook usa (`hasNewerDecisiveCharge`).
    PaymentService,
    // Exportado para a area de operacoes: a recuperacao de um evento esgotado
    // roda uma tentativa DE VERDADE, pelo mesmo caminho do webhook, em vez de
    // so mexer no status.
    WebhookProcessor,
  ],
})
export class BillingModule {}
