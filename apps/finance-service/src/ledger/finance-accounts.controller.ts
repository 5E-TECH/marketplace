import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ElchiAccountQueryDto,
  ElchiParcelsQueryDto,
  ElchiTariffGapsQueryDto,
  FINANCE_ACCOUNTS_RPC,
  FinanceAccountEntriesQueryDto,
  FinanceAccountsQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ElchiAccountService } from './elchi-account.service';
import { FinanceAccountsService } from './finance-accounts.service';

/** BE-62: moliya hisoblari (turlar, egalar, yozuvlar, MOL-1) va Elchi hisobi — faqat o‘qish RPC lari. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FinanceAccountsController {
  constructor(
    private readonly accounts: FinanceAccountsService,
    private readonly elchi: ElchiAccountService,
  ) {}

  @MessagePattern({ cmd: FINANCE_ACCOUNTS_RPC.OVERVIEW })
  overview(@Payload() input: { query?: FinanceAccountsQueryDto }) {
    return this.accounts.overview(input?.query ?? {});
  }

  /** `ownerId` — yo‘ldagi qiymat: tizim hisobida «-», optovik/sotuvchida raqam (`parseAccountOwner`). */
  @MessagePattern({ cmd: FINANCE_ACCOUNTS_RPC.ENTRIES })
  entries(
    @Payload()
    input: {
      type?: string;
      ownerId?: string;
      query?: FinanceAccountEntriesQueryDto;
    },
  ) {
    return this.accounts.entries(
      input?.type,
      input?.ownerId,
      input?.query ?? {},
    );
  }

  @MessagePattern({ cmd: FINANCE_ACCOUNTS_RPC.ELCHI })
  elchiAccount(@Payload() input: { query?: ElchiAccountQueryDto }) {
    return this.elchi.summary(input?.query ?? {});
  }

  @MessagePattern({ cmd: FINANCE_ACCOUNTS_RPC.ELCHI_PARCELS })
  elchiParcels(@Payload() input: { query?: ElchiParcelsQueryDto }) {
    return this.elchi.parcels(input?.query ?? {});
  }

  /** Q78: tarif farqi — faqat ko‘rsatiladi, ledger yozuvlari o‘zgarmaydi. */
  @MessagePattern({ cmd: FINANCE_ACCOUNTS_RPC.ELCHI_TARIFF_GAPS })
  elchiTariffGaps(@Payload() input: { query?: ElchiTariffGapsQueryDto }) {
    return this.elchi.tariffGaps(input?.query ?? {});
  }
}
