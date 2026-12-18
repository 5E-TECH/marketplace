import { ApiProperty } from '@nestjs/swagger';
import { AdminSellerDto } from './admin-seller.dto';
import { AdminStreamDto } from './admin-stream.dto';
import { FraudActionPageDto } from './lead-fraud.dto';
import { SelfEmployedInfoDto } from './self-employed.dto';
import { AffiliateBalanceDto, WithdrawalPageDto } from './withdrawal.dto';

// BE-55: admin sotuvchilar ro‘yxati sahifasi va sotuvchi kartasi (FE-35). Kartada har blok alohida manbadan:
// ishlamay qolgan manba bloki null bo‘ladi va nomi `unavailable` ga yoziladi (identity va lid — majburiy).

export class AdminSellerPeriodDto {
  @ApiProperty({ example: '2026-11-19', description: 'Toshkent kuni (kiradi)' })
  from: string;
  @ApiProperty({ example: '2026-12-18', description: 'Toshkent kuni (kiradi)' })
  to: string;
}

export class AdminSellersPageDto {
  @ApiProperty({ type: [AdminSellerDto] }) items: AdminSellerDto[];
  @ApiProperty({ example: 41 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 3 }) totalPages: number;
  @ApiProperty({ type: () => AdminSellerPeriodDto })
  period: AdminSellerPeriodDto;
  @ApiProperty({
    type: [String],
    example: [],
    description:
      'Javob bermagan manbalar (masalan `finance` — balans va JShShIR null)',
  })
  unavailable: string[];
}

export class AdminSellerBlockEventDto {
  @ApiProperty({ enum: ['BLOCK', 'UNBLOCK'] }) action: 'BLOCK' | 'UNBLOCK';
  @ApiProperty({ example: '2026-12-01T10:00:00.000Z' }) at: Date;
  @ApiProperty({ type: String, nullable: true, example: 'Akmal Sobirov' }) by:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: '7' }) byId:
    string | null;
  @ApiProperty({ type: String, nullable: true, example: 'Aldovli reklama' })
  reason: string | null;
}

export class AdminSellerCardDto {
  @ApiProperty({ type: () => AdminSellerDto }) seller: AdminSellerDto;
  @ApiProperty({ type: () => AdminSellerPeriodDto })
  period: AdminSellerPeriodDto;

  @ApiProperty({
    type: () => AffiliateBalanceDto,
    nullable: true,
    description:
      'Ledger balansi (finance.withdrawal.balance) — sotuvchi kabinetidagi bilan bir xil',
  })
  balance: AffiliateBalanceDto | null;

  @ApiProperty({
    type: [AdminStreamDto],
    description: 'Sahifalar (eng ko‘pi 100 ta, yangilari oldin)',
  })
  streams: AdminStreamDto[];
  @ApiProperty({ example: 3 }) streamsTotal: number;

  @ApiProperty({
    type: () => WithdrawalPageDto,
    nullable: true,
    description: 'Oxirgi 10 ta pul yechish',
  })
  withdrawals: WithdrawalPageDto | null;

  @ApiProperty({
    type: () => FraudActionPageDto,
    nullable: true,
    description:
      'Choralar: firibgarlik markazi va admin to‘xtatish/qayta ochish (oxirgi 20 ta)',
  })
  measures: FraudActionPageDto | null;

  @ApiProperty({
    type: [AdminSellerBlockEventDto],
    nullable: true,
    description: 'Bloklash va blokdan chiqarish tarixi (oxirgi 20 ta)',
  })
  blocks: AdminSellerBlockEventDto[] | null;

  @ApiProperty({ type: () => SelfEmployedInfoDto, nullable: true })
  selfEmployed: SelfEmployedInfoDto | null;

  @ApiProperty({ type: [String], example: [] }) unavailable: string[];
}
