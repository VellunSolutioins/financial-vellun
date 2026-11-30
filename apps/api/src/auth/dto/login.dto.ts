import { IsBoolean, IsEmail, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class LoginDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  password!: string;

  /**
   * "Manter conectado". Sem ele, a sessão acaba ao fechar o navegador, depois
   * de 2 h sem uso ou em 12 h; com ele, 7 dias sem uso ou 30 no máximo.
   */
  @ApiProperty({ required: false, default: false })
  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}
