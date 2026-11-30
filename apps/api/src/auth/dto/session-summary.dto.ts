import { ApiProperty } from '@nestjs/swagger';

/** Um aparelho conectado à conta, como "Minha Conta" lista. */
export class SessionSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true, type: String, example: 'Chrome' })
  browser!: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Windows' })
  os!: string | null;

  @ApiProperty({ description: 'Celular ou tablet' })
  mobile!: boolean;

  @ApiProperty({ description: 'Quando entrou' })
  createdAt!: Date;

  @ApiProperty({ description: 'Última renovação da sessão (aproximadamente o último uso)' })
  lastUsedAt!: Date;

  @ApiProperty({ description: 'Entrou com "Manter conectado"' })
  persistent!: boolean;

  @ApiProperty({ description: 'É a sessão deste navegador' })
  current!: boolean;
}
