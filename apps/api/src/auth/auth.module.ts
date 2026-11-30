import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { WhatsappLinkModule } from '../whatsapp-link/whatsapp-link.module';
import { MailModule } from '../mail/mail.module';
import { PasswordChangeNotifier } from './password-change-notifier.service';
import { PasswordResetService } from './password-reset.service';
import { PasswordResetRetentionService } from './password-reset-retention.service';
import { SessionRetentionService } from './session-retention.service';

@Module({
  imports: [PassportModule, JwtModule.register({}), WhatsappLinkModule, MailModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionService,
    PasswordResetService,
    PasswordResetRetentionService,
    SessionRetentionService,
    PasswordChangeNotifier,
    JwtStrategy,
  ],
  exports: [AuthService, SessionService, PasswordChangeNotifier],
})
export class AuthModule {}
