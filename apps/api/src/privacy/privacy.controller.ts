import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import { Request, Response } from 'express';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuthenticatedUser, SessionService } from '../auth/session.service';
import { AccountDeletionService } from './account-deletion.service';
import { AccountExportService } from './account-export.service';
import { DeleteAccountDto } from './dto/delete-account.dto';

/**
 * Autoatendimento de privacidade (plano 022, fase 3.2).
 *
 * **Sem `ActiveSubscriptionGuard` de propósito:** quem está bloqueado por falta de
 * pagamento também precisa poder exportar os dados e sair.
 */
@ApiCookieAuth()
@ApiTags('privacy')
@UseGuards(JwtAuthGuard)
@Controller('privacy')
export class PrivacyController {
  constructor(
    private readonly deletion: AccountDeletionService,
    private readonly exporter: AccountExportService,
    private readonly sessions: SessionService,
  ) {}

  /** O que a exclusão faria, para o modal de confirmação. Só leitura. */
  @Get('account/preview')
  preview(@Req() req: Request) {
    const user = req.user as AuthenticatedUser;
    return this.deletion.preview(user.id);
  }

  /**
   * Exclui a conta de quem está logado. Pede a **senha atual** (a conta some para
   * sempre, e uma sessão roubada não pode bastar) e, por isso, também serve de
   * oráculo de senha: o limite é o mesmo do login. POST e não DELETE porque o
   * cliente HTTP do app não envia corpo em DELETE.
   */
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Post('account/delete')
  async deleteAccount(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: DeleteAccountDto,
  ) {
    const user = req.user as AuthenticatedUser;
    // Senha errada não toca em nada, nem no Asaas.
    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    // 403 e não 401: o cliente HTTP do app trata 401 como "sessão vencida", renova e
    // repete o pedido, e a senha errada gastaria duas das cinco tentativas do limite.
    if (!valid) throw new ForbiddenException('Senha incorreta');

    await this.deletion.execute(user.id, { requestedBy: 'user' });
    // A sessão saiu na cascata; os cookies ainda estão no navegador.
    this.sessions.clearAuthCookies(res);
    return { message: 'Conta excluída.' };
  }

  /** Os dados do titular em JSON, para baixar. */
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Get('export')
  async export(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = req.user as AuthenticatedUser;
    const result = await this.exporter.export(user.id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="zeloo-meus-dados-${result.exportedAt.slice(0, 10)}.json"`,
    );
    return result;
  }
}
