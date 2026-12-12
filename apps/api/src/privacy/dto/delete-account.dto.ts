import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class DeleteAccountDto {
  /** A senha atual: apagar a conta é irreversível, e uma sessão roubada não basta. */
  @ApiProperty()
  @IsString()
  @MinLength(1)
  password!: string;
}
