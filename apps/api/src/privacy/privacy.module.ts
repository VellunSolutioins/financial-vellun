import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { PrivacyController } from './privacy.controller';
import { PrivacyCoreModule } from './privacy-core.module';

/**
 * Privacidade: exclusão de conta, exportação de dados e fim da guarda da cobrança
 * anônima. A tela de Minha Conta (`PrivacyController`) e o script de último recurso
 * (plano 022, fases 3.2 e 3.3) chamam o mesmo `AccountDeletionService`.
 */
@Module({
  imports: [AuthModule, PrivacyCoreModule],
  controllers: [PrivacyController],
})
export class PrivacyModule {}
