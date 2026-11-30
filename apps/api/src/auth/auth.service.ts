import { randomBytes } from 'node:crypto';

import { Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { AccountType, ProfileType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEmail } from '../common/email.util';
import { fieldConflict } from '../common/field-errors';
import { SecurityEventsService } from '../security-events/security-events.service';
import { WhatsappLinkService } from '../whatsapp-link/whatsapp-link.service';
import { EmailChangeService } from './email-change.service';
import {
  LOGIN_MAX_FAILURES,
  LoginAttemptsService,
  tooManyLoginAttempts,
} from './login-attempts.service';
import { SessionMeta, SessionService } from './session.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';

/** Custo do bcrypt das senhas (cadastro, troca e redefinição usam o mesmo). */
const BCRYPT_COST = 12;

@Injectable()
export class AuthService implements OnModuleInit {
  /**
   * Hash de uma senha aleatória, com o custo das senhas reais. Com e-mail sem
   * conta, o login compara contra ele: a resposta leva o mesmo tempo e não
   * revela quem tem cadastro. Calculado na subida (`onModuleInit`), sem travá-la.
   */
  private dummyHash?: Promise<string>;

  constructor(
    private prisma: PrismaService,
    private sessions: SessionService,
    private whatsappLink: WhatsappLinkService,
    private loginAttempts: LoginAttemptsService,
    private securityEvents: SecurityEventsService,
    private emailChange: EmailChangeService,
  ) {}

  onModuleInit(): void {
    void this.getDummyHash();
  }

  private getDummyHash(): Promise<string> {
    return (this.dummyHash ??= bcrypt.hash(randomBytes(16).toString('hex'), BCRYPT_COST));
  }

  /**
   * Cria a conta. O telefone fica só como dado de cadastro: o vínculo com o
   * WhatsApp exige o desafio de posse (`/users/me/phone/verification`), e a
   * boas-vindas passou a ser a resposta do bot a esse desafio — enviá-la aqui
   * mandava mensagem, com o nome do cadastrante, a um número não comprovado.
   *
   * Também não se consulta mais se o telefone já pertence a outra conta: isso
   * revelava quais números têm cadastro, e quem provar a posse leva o vínculo.
   */
  async register(dto: RegisterDto) {
    const email = normalizeEmail(dto.email);
    const exists = await this.findUserByEmail(email);
    // Reservado: é o e-mail antigo de uma conta que ainda pode desfazer a troca.
    if (exists || (await this.emailChange.isReserved(email))) {
      throw fieldConflict('email', 'Email já cadastrado');
    }

    if (dto.profileType === ProfileType.individual) {
      if (dto.cpf) {
        const cpfExists = await this.prisma.individualProfile.findUnique({
          where: { cpf: dto.cpf },
        });
        if (cpfExists) throw fieldConflict('cpf', 'CPF já cadastrado');
      }
    } else {
      const cnpjExists = await this.prisma.businessProfile.findUnique({
        where: { cnpj: dto.cnpj },
      });
      if (cnpjExists) throw fieldConflict('cnpj', 'CNPJ já cadastrado');
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_COST);
    const user = await this.prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          name: dto.name,
          email,
          phone: dto.phone,
          passwordHash,
          profileType: dto.profileType,
          postalCode: dto.postalCode,
          street: dto.street,
          addressNumber: dto.addressNumber,
          complement: dto.complement,
          neighborhood: dto.neighborhood,
          city: dto.city,
          state: dto.state,
        },
      });

      // Sem CPF, o perfil PF nasce quando ele for informado em "Minha Conta".
      if (dto.profileType === ProfileType.individual) {
        if (dto.cpf) {
          await tx.individualProfile.create({
            data: {
              userId: createdUser.id,
              cpf: dto.cpf,
              birthDate: dto.birthDate ? new Date(dto.birthDate) : undefined,
            },
          });
        }
      } else {
        await tx.businessProfile.create({
          data: {
            userId: createdUser.id,
            companyName: dto.companyName!,
            tradeName: dto.tradeName,
            cnpj: dto.cnpj!,
          },
        });
      }

      await tx.account.create({
        data: {
          userId: createdUser.id,
          name: 'Conta Principal',
          type: AccountType.checking,
          initialBalance: 0,
          currentBalance: 0,
          currency: 'BRL',
        },
      });

      return createdUser;
    });

    const { passwordHash: _, ...result } = user;
    return result;
  }

  /**
   * Login com senha. Além do limite por IP da rota, cada e-mail aceita
   * `LOGIN_MAX_FAILURES` falhas por janela; o bloqueio vale exista a conta ou
   * não, e com a conta inexistente a resposta leva o mesmo tempo.
   */
  async login(dto: LoginDto, meta: SessionMeta = {}) {
    const email = normalizeEmail(dto.email);
    // Reserva a tentativa antes de comparar a senha: contar só a falha, depois
    // do bcrypt, deixava uma rajada simultânea passar inteira pelo limite.
    const { attempt, retryAfterMs } = await this.loginAttempts.consume(email);
    if (attempt > LOGIN_MAX_FAILURES) throw tooManyLoginAttempts(retryAfterMs);

    const user = await this.findUserByEmail(email);
    const valid = await bcrypt.compare(
      dto.password,
      user?.passwordHash ?? (await this.getDummyHash()),
    );
    if (!user || !valid) {
      // Só com a conta existente: no máximo uma linha por tentativa aceita, o
      // que impede encher a trilha de propósito. Sem esperar a gravação (ela
      // não lança): o tempo da resposta não pode diferenciar conta existente
      // de inexistente.
      if (user) {
        void this.securityEvents.record(user.id, 'login_failed', {
          ...meta,
          metadata: { tentativa: attempt },
        });
      }
      throw new UnauthorizedException('Credenciais inválidas');
    }
    await this.loginAttempts.clear(email);

    const [tokens, whatsappVerified] = await Promise.all([
      this.sessions.createSession(user.id, meta, { persistent: dto.remember === true }),
      this.whatsappLink.hasLinkedPhone(user.id),
    ]);
    const { passwordHash: _, ...result } = user;
    return { user: { ...result, whatsappVerified }, tokens };
  }

  async me(userId: string) {
    const [user, whatsappVerified] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        include: { individualProfile: true, businessProfile: true },
      }),
      this.whatsappLink.hasLinkedPhone(userId),
    ]);
    if (!user) throw new UnauthorizedException();

    const hasProfile =
      user.profileType === 'individual' ? !!user.individualProfile : !!user.businessProfile;

    const { passwordHash: _, individualProfile, businessProfile, ...rest } = user;
    return { ...rest, hasProfile, whatsappVerified };
  }

  /**
   * Busca por e-mail sem diferenciar maiúsculas: contas antigas foram gravadas
   * como digitadas, antes de o e-mail passar a ser normalizado.
   */
  private findUserByEmail(email: string) {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
  }
}
