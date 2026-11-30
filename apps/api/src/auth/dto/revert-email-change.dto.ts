import { IsString, Matches, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { INVALID_REVERT_LINK_MESSAGE } from '../email-change.service';

export class RevertEmailChangeDto {
  /** Token do link "Não fui eu" enviado ao e-mail antigo: 32 bytes em hexadecimal. */
  @ApiProperty({ description: 'Token recebido no link "Não fui eu"' })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: INVALID_REVERT_LINK_MESSAGE })
  token!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'A senha deve ter ao menos 8 caracteres' })
  newPassword!: string;
}
