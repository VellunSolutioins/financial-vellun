import { Module } from '@nestjs/common';

import { BillingModule } from '../billing/billing.module';
import { MailModule } from '../mail/mail.module';
import { AccountDeletionService } from './account-deletion.service';
import { AccountExportService } from './account-export.service';
import { BillingRetentionService } from './billing-retention.service';

/**
 * O núcleo de privacidade, sem rota e sem login: o que o script de último recurso
 * (`privacy:delete-account`) sobe sozinho, sem o `AppModule` inteiro.
 */
@Module({
  imports: [BillingModule, MailModule],
  providers: [AccountDeletionService, AccountExportService, BillingRetentionService],
  exports: [AccountDeletionService, AccountExportService],
})
export class PrivacyCoreModule {}
