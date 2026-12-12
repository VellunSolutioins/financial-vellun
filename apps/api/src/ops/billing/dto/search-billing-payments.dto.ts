import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEmail, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/**
 * Busca de pagamentos para estorno: por e-mail do cliente ou por id do
 * pagamento (o nosso ou o do Asaas). Exatamente um dos dois.
 */
export class SearchBillingPaymentsDto {
  @ApiPropertyOptional({ description: 'E-mail do cliente. Exige permissão de dado sensível.' })
  @IsOptional()
  @IsEmail({}, { message: 'E-mail inválido' })
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ description: 'Id do pagamento (interno ou `pay_…` do Asaas).' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 10, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  pageSize?: number;
}
