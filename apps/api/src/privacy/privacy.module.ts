import { Module } from '@nestjs/common';

import { BillingModule } from '../billing/billing.module';
import { MailModule } from '../mail/mail.module';
import { AccountDeletionService } from './account-deletion.service';
import { BillingRetentionService } from './billing-retention.service';

/**
 * Privacidade: exclusão de conta e fim da guarda da cobrança anônima.
 *
 * Ainda sem rota: a tela de Minha Conta e o script de último recurso (plano 022,
 * fase 3.2 e 3.3) chamam o `AccountDeletionService`.
 */
@Module({
  imports: [BillingModule, MailModule],
  providers: [AccountDeletionService, BillingRetentionService],
  exports: [AccountDeletionService],
})
export class PrivacyModule {}
