import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class CancelSubscriptionDto {
  @ApiProperty({
    required: false,
    description:
      'Pedir também o reembolso integral (só dentro do prazo de arrependimento, uma vez por conta).',
  })
  @IsOptional()
  @IsBoolean()
  refund?: boolean;
}
