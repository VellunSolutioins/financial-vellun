import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { issueCsrfCookie } from '../common/csrf.util';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { RevertEmailChangeDto } from './dto/revert-email-change.dto';
import { SessionSummaryDto } from './dto/session-summary.dto';
import { describeUserAgent } from './user-agent.util';
import { EmailChangeService } from './email-change.service';
import { PasswordResetService } from './password-reset.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { AuthenticatedUser, REFRESH_COOKIE, SessionService } from './session.service';
import { SecurityEventsService } from '../security-events/security-events.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private sessions: SessionService,
    private securityEvents: SecurityEventsService,
    private passwordReset: PasswordResetService,
    private emailChange: EmailChangeService,
  ) {}

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  async register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const meta = { userAgent: req.headers['user-agent'], ip: req.ip };
    const { user, tokens } = await this.authService.login(dto, meta);
    this.sessions.setAuthCookies(res, tokens);
    // Best-effort: falhar em registrar não pode impedir a entrada.
    await this.securityEvents.record(user.id, 'login', {
      ...meta,
      metadata: { manterConectado: tokens.persistent },
    });
    return user;
  }

  /** Revoga a sessão atual no servidor, além de apagar os cookies. */
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const sessionId = await this.sessions.sessionIdFromRequest(req);
    if (sessionId) await this.sessions.revokeSession(sessionId);
    this.sessions.clearAuthCookies(res);
    return { message: 'Logout realizado com sucesso' };
  }

  /** Encerra a sessão em todos os dispositivos, inclusive neste. */
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard)
  @Post('logout-all')
  async logoutAll(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = req.user as AuthenticatedUser;
    const encerradas = await this.sessions.revokeAllForUser(user.id);
    await this.securityEvents.record(user.id, 'sessions_revoked', {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { sessoesEncerradas: encerradas },
    });
    this.sessions.clearAuthCookies(res);
    return { message: 'Todas as sessões foram encerradas' };
  }

  /**
   * Aparelhos conectados à conta, para "Minha Conta". Leva só o resumo do
   * navegador e do sistema; IP e `User-Agent` bruto não saem daqui.
   */
  @ApiCookieAuth()
  @ApiOkResponse({ type: SessionSummaryDto, isArray: true })
  @UseGuards(JwtAuthGuard)
  @Get('sessions')
  async listSessions(@Req() req: Request): Promise<SessionSummaryDto[]> {
    const user = req.user as AuthenticatedUser;
    const sessions = await this.sessions.listActive(user.id);
    return sessions.map((session) => ({
      id: session.id,
      ...describeUserAgent(session.userAgent),
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt,
      persistent: session.persistent,
      current: session.id === user.sessionId,
    }));
  }

  /**
   * Desconecta um aparelho da lista. O deste navegador sai por "Sair" (que
   * também apaga os cookies), não por aqui.
   */
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete('sessions/:id')
  async revokeSession(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: Request,
  ): Promise<void> {
    const user = req.user as AuthenticatedUser;
    if (id === user.sessionId) {
      throw new BadRequestException('Para sair deste aparelho, use "Sair".');
    }
    if (!(await this.sessions.revokeOwnSession(user.id, id))) {
      throw new NotFoundException('Este aparelho já foi desconectado.');
    }
    await this.securityEvents.record(user.id, 'session_revoked', {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      metadata: { sessionId: id },
    });
  }

  /**
   * Pede o link de redefinição. A resposta é sempre a mesma, exista a conta ou
   * não. Limite apertado por IP; o serviço ainda segura um e-mail por minuto
   * por conta.
   */
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    return this.passwordReset.requestReset(dto.email, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  /**
   * Troca a senha pelo token do e-mail e encerra todas as sessões da conta.
   * Os cookies de sessão deste navegador, se houver, saem junto: a sessão a
   * que eles apontam acabou de ser revogada.
   */
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('reset-password')
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.passwordReset.resetPassword(dto.token, dto.newPassword, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    this.sessions.clearAuthCookies(res);
    return result;
  }

  /**
   * "Não fui eu": pelo link enviado ao e-mail antigo, devolve a conta a ele,
   * troca a senha e encerra todas as sessões. Os cookies deste navegador, se
   * houver, saem junto.
   */
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('email-change/revert')
  async revertEmailChange(
    @Body() dto: RevertEmailChangeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.emailChange.revert(dto.token, dto.newPassword, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    this.sessions.clearAuthCookies(res);
    return result;
  }

  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const tokens = await this.sessions.refresh(req.cookies?.[REFRESH_COOKIE], {
      userAgent: req.headers['user-agent'],
      ip: req.ip,
    });
    this.sessions.setAuthCookies(res, tokens);
    return { message: 'Token renovado' };
  }

  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Reemite o token CSRF para que sessões já existentes recebam o cookie.
    issueCsrfCookie(res, this.sessions.cookieOptions);
    const user = req.user as AuthenticatedUser;
    return this.authService.me(user.id);
  }
}
