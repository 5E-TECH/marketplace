import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateProductDto,
  LegalDocumentDto,
  ReviewWholesalerInput,
  RpcHttpExceptionFilter,
  SelfRegisterWholesalerInput,
  WHOLESALER_ATTENTION_RPC,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerDocumentKind,
  WholesalerPricingQueryDto,
  WholesalerProductsQueryDto,
} from '@app/common';
import { WholesalerCabinetService } from './wholesaler-cabinet.service';
import { wholesalerContractPdf } from './wholesaler-contract-pdf';

/** BE-30: optovik kabineti (gateway `wholesaler/*`, `auth/register/wholesaler`, `admin/wholesalers/*`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerCabinetController {
  constructor(private readonly svc: WholesalerCabinetService) {}

  @MessagePattern({ cmd: RPC.TIN_FREE })
  tinFree(@Payload() data: { tin: string }) {
    return this.svc.tinFree(data?.tin);
  }

  @MessagePattern({ cmd: RPC.SELF_REGISTER })
  selfRegister(@Payload() data: SelfRegisterWholesalerInput) {
    return this.svc.selfRegister(data);
  }

  @MessagePattern({ cmd: RPC.REVIEW })
  review(@Payload() data: ReviewWholesalerInput) {
    return this.svc.review(data);
  }

  @MessagePattern({ cmd: RPC.LINK_OWNER })
  linkOwner(@Payload() data: { wholesalerId: string; ownerUserId: string }) {
    return this.svc.linkOwner(data);
  }

  /** `withChanges: true` — rekvizit va bank so‘rovlari bilan (BE-25 13-tur; `GET/POST /wholesaler/profile`). */
  @MessagePattern({ cmd: RPC.ME })
  me(@Payload() data: { ownerUserId: string; withChanges?: boolean }) {
    return this.svc.me(
      String(data?.ownerUserId ?? ''),
      data?.withChanges === true,
    );
  }

  @MessagePattern({ cmd: RPC.PRODUCT_CREATE })
  createProduct(
    @Payload() data: { ownerUserId: string; dto: CreateProductDto },
  ) {
    return this.svc.createProduct(String(data?.ownerUserId ?? ''), data?.dto);
  }

  @MessagePattern({ cmd: RPC.PRODUCT_LIST })
  listProducts(
    @Payload()
    data: {
      ownerUserId: string;
      query?: WholesalerProductsQueryDto;
    },
  ) {
    return this.svc.listProducts(
      String(data?.ownerUserId ?? ''),
      data?.query ?? {},
    );
  }

  @MessagePattern({ cmd: RPC.PRODUCT_GET })
  getProduct(@Payload() data: { ownerUserId: string; productId: string }) {
    return this.svc.getProduct(
      String(data?.ownerUserId ?? ''),
      String(data?.productId ?? ''),
    );
  }

  @MessagePattern({ cmd: RPC.PRICING })
  pricing(
    @Payload()
    data: {
      ownerUserId: string;
      productId: string;
      query?: WholesalerPricingQueryDto;
    },
  ) {
    return this.svc.pricingView(
      String(data?.ownerUserId ?? ''),
      String(data?.productId ?? ''),
      data?.query ?? {},
    );
  }

  /** BE-25 (FE-23 §3): kabinetda elektron shartnomani imzolash. */
  @MessagePattern({ cmd: RPC.CONTRACT_ACCEPT })
  acceptContract(
    @Payload() data: { ownerUserId: string; contractVersion: string },
  ) {
    return this.svc.acceptContract(data);
  }

  /** BE-25 (FE-23 §5): taklif formasida narx hisobi. */
  @MessagePattern({ cmd: RPC.PRICING_PREVIEW })
  pricingPreview(
    @Payload()
    data: {
      ownerUserId: string;
      query: { basePrice: number; weightGrams: number; categoryId?: string };
    },
  ) {
    return this.svc.pricingPreview(
      String(data?.ownerUserId ?? ''),
      data?.query,
    );
  }

  @MessagePattern({ cmd: RPC.VARIANTS })
  variants(@Payload() data: { wholesalerId: string }) {
    return this.svc.variants(String(data?.wholesalerId ?? ''));
  }

  /** BE-25 (FE-25): «Diqqat talab qiladi» va aktlar uchun optoviklar va variantlar. */
  @MessagePattern({ cmd: WHOLESALER_ATTENTION_RPC.CATALOG_VARIANTS })
  attentionVariants(@Payload() data: { wholesalerId?: string | null }) {
    return this.svc.attentionVariants(data ?? {});
  }

  @MessagePattern({ cmd: RPC.DOCUMENT_ADD })
  addDocument(
    @Payload()
    data: {
      ownerUserId: string;
      kind: WholesalerDocumentKind;
      productId?: string | null;
      objectKey: string;
      fileName: string;
      contentType: string;
      size: number;
    },
  ) {
    return this.svc.addDocument(data);
  }

  @MessagePattern({ cmd: RPC.DOCUMENT_LIST })
  listDocuments(@Payload() data: { wholesalerId: string }) {
    return this.svc.listDocuments(String(data?.wholesalerId ?? ''));
  }

  @MessagePattern({ cmd: RPC.DOCUMENT_GET })
  getDocument(@Payload() data: { id: string }) {
    return this.svc.getDocument(String(data?.id ?? ''));
  }

  /** BE-25 (FE-23 §2): admin hujjatni ochdi — `reviewedAt` (birinchi marta). */
  @MessagePattern({ cmd: RPC.DOCUMENT_REVIEWED })
  documentReviewed(
    @Payload()
    data: {
      wholesalerId: string;
      documentId: string;
      reviewerId: string;
    },
  ) {
    return this.svc.markDocumentReviewed(data);
  }

  /** Shartnoma PDF — matn identity dan (gateway beradi), rekvizitlar shu yerdan. */
  @MessagePattern({ cmd: RPC.CONTRACT_PDF })
  async contractPdf(
    @Payload() data: { wholesalerId: string; contract: LegalDocumentDto },
  ) {
    const shop = await this.svc.byId(data?.wholesalerId);
    return wholesalerContractPdf(await this.svc.profile(shop), data.contract);
  }
}
