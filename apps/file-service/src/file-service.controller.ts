import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ACADEMY_RPC,
  AFFILIATE_DOCUMENT_RPC,
  CREATIVE_RPC,
  CreativeType,
  INBOUND_DISPUTE_RPC,
  OPERATOR_APPLICATION_RPC,
  PRODUCT_CERTIFICATE_RPC,
  RETURN_INSPECTION_RPC,
  RETURN_PHOTO_RPC,
  RpcHttpExceptionFilter,
  UploadFileCommand,
  WHOLESALER_CABINET_RPC,
  WHOLESALER_RETURN_RPC,
} from '@app/common';
import { CreativeFileService } from './creative-file.service';
import { PrivateFileService } from './private-file.service';
import { FileServiceService } from './file-service.service';

@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FileServiceController {
  constructor(
    private readonly files: FileServiceService,
    private readonly creatives: CreativeFileService,
    private readonly privateFiles: PrivateFileService,
  ) {}

  @MessagePattern({ cmd: 'file.upload' })
  upload(@Payload() command: UploadFileCommand) {
    return this.files.uploadFile(command);
  }

  /** BE-08: kreativ yuklash uchun imzolangan POST policy. */
  @MessagePattern({ cmd: CREATIVE_RPC.UPLOAD_POLICY })
  creativeUploadPolicy(
    @Payload()
    data: {
      productId: string;
      type: CreativeType;
      contentType: string;
      size: number;
    },
  ) {
    return this.creatives.uploadPolicy(data);
  }

  /** BE-08: yuklangan kreativ faylini tekshirish. */
  @MessagePattern({ cmd: CREATIVE_RPC.VERIFY })
  creativeVerify(@Payload() data: { productId: string; objectKey: string }) {
    return this.creatives.verify(data);
  }

  @MessagePattern({ cmd: CREATIVE_RPC.REMOVE })
  creativeRemove(@Payload() data: { objectKey: string }) {
    return this.creatives.remove(data);
  }

  /** BE-85: akademiya dars videosi uchun imzolangan POST policy. */
  @MessagePattern({ cmd: ACADEMY_RPC.VIDEO_UPLOAD_POLICY })
  academyUploadPolicy(
    @Payload() data: { courseId: string; contentType: string; size: number },
  ) {
    return this.creatives.academyUploadPolicy(data);
  }

  /** BE-85: yuklangan dars videosini tekshirish va `academy/` ga ko‘chirish. */
  @MessagePattern({ cmd: ACADEMY_RPC.VIDEO_VERIFY })
  academyVerify(@Payload() data: { courseId: string; objectKey: string }) {
    return this.creatives.academyVerify(data);
  }

  @MessagePattern({ cmd: ACADEMY_RPC.VIDEO_REMOVE })
  academyRemove(@Payload() data: { objectKey: string }) {
    return this.creatives.academyRemove(data);
  }

  /** BE-30: optovikning yopiq hujjatlari (KYC, sertifikat). */
  @MessagePattern({ cmd: WHOLESALER_CABINET_RPC.PRIVATE_UPLOAD_POLICY })
  privateUploadPolicy(
    @Payload()
    data: {
      wholesalerId: string;
      contentType: string;
      size: number;
    },
  ) {
    return this.privateFiles.uploadPolicy(data);
  }

  @MessagePattern({ cmd: WHOLESALER_CABINET_RPC.PRIVATE_VERIFY })
  privateVerify(@Payload() data: { wholesalerId: string; objectKey: string }) {
    return this.privateFiles.verify(data);
  }

  @MessagePattern({ cmd: WHOLESALER_CABINET_RPC.PRIVATE_GET })
  privateGet(@Payload() data: { objectKey: string }) {
    return this.privateFiles.get(data);
  }

  /** BE-25 5-tur: sotuvchining maqom ma’lumotnomasi (yopiq). */
  @MessagePattern({ cmd: AFFILIATE_DOCUMENT_RPC.STORE })
  storeAffiliateDocument(
    @Payload()
    data: {
      affiliateId: string;
      fileName: string;
      base64: string;
    },
  ) {
    return this.privateFiles.storeAffiliateDocument(data);
  }

  @MessagePattern({ cmd: AFFILIATE_DOCUMENT_RPC.COMMIT })
  commitAffiliateDocument(
    @Payload()
    data: {
      affiliateId: string;
      documentId: string;
      deadline: number;
    },
  ) {
    return this.privateFiles.commitAffiliateDocument(data);
  }

  /** BE-25 (FE-26): qaytarish so‘roviga mijoz rasmi (yopiq). */
  @MessagePattern({ cmd: RETURN_PHOTO_RPC.STORE })
  storeReturnPhoto(
    @Payload() data: { returnId: string; base64: string; deadline: number },
  ) {
    return this.privateFiles.storeReturnPhoto(data);
  }

  @MessagePattern({ cmd: RETURN_PHOTO_RPC.REMOVE })
  removeReturnPhoto(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeReturnPhoto(data);
  }

  /** BE-25 (FE-18 §3.3): brak aktiga rasm (yopiq). */
  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.PHOTO_STORE })
  storeReturnDefectPhoto(
    @Payload() data: { orderId: string; base64: string; deadline: number },
  ) {
    return this.privateFiles.storeReturnDefectPhoto(data);
  }

  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.PHOTO_REMOVE })
  removeReturnDefectPhoto(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeReturnDefectPhoto(data);
  }

  /** BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz va javob fayllari (yopiq). */
  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.STORE_FILE })
  storeInboundDisputeFile(
    @Payload()
    data: {
      shipmentId: string;
      fileName: string;
      base64: string;
      deadline: number;
    },
  ) {
    return this.privateFiles.storeInboundDisputeFile(data);
  }

  @MessagePattern({ cmd: INBOUND_DISPUTE_RPC.REMOVE_FILE })
  removeInboundDisputeFile(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeInboundDisputeFile(data);
  }

  /** BE-57 (R13): imzolangan OT-akt skani — yopiq, akt papkasida. */
  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.STORE_FILE })
  storeWholesalerReturnActFile(
    @Payload()
    data: {
      actId: string;
      fileName: string;
      base64: string;
      deadline: number;
    },
  ) {
    return this.privateFiles.storeWholesalerReturnActFile(data);
  }

  @MessagePattern({ cmd: WHOLESALER_RETURN_RPC.REMOVE_FILE })
  removeWholesalerReturnActFile(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeWholesalerReturnActFile(data);
  }

  /** BE-80: YaTT operator guvohnomasi (yopiq). */
  @MessagePattern({ cmd: OPERATOR_APPLICATION_RPC.STORE_FILE })
  storeOperatorDocument(
    @Payload()
    data: {
      operatorId: string;
      fileName: string;
      base64: string;
      deadline: number;
    },
  ) {
    return this.privateFiles.storeOperatorDocument(data);
  }

  @MessagePattern({ cmd: OPERATOR_APPLICATION_RPC.REMOVE_FILE })
  removeOperatorDocument(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeOperatorDocument(data);
  }

  @MessagePattern({ cmd: AFFILIATE_DOCUMENT_RPC.REMOVE })
  removeAffiliateDocument(
    @Payload() data: { affiliateId: string; objectKey: string },
  ) {
    return this.privateFiles.removeAffiliateDocument(data);
  }

  /** BE-144: admin yuklagan mahsulot sertifikati (yopiq, optovik papkasida). */
  @MessagePattern({ cmd: PRODUCT_CERTIFICATE_RPC.STORE_FILE })
  storeProductCertificate(
    @Payload()
    data: {
      wholesalerId: string;
      fileName: string;
      base64: string;
      deadline: number;
    },
  ) {
    return this.privateFiles.storeProductCertificate(data);
  }

  @MessagePattern({ cmd: PRODUCT_CERTIFICATE_RPC.REMOVE_FILE })
  removeProductCertificate(@Payload() data: { objectKey: string }) {
    return this.privateFiles.removeProductCertificate(data);
  }
}
