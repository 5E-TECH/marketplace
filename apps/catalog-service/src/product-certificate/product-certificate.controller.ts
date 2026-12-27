import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  PRODUCT_CERTIFICATE_RPC as RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ProductCertificateService } from './product-certificate.service';

/** BE-144: admin mahsulot sertifikati (gateway `admin/products/:id/certificate`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ProductCertificateController {
  constructor(private readonly svc: ProductCertificateService) {}

  @MessagePattern({ cmd: RPC.GET })
  get(@Payload() data: { productId: string }) {
    return this.svc.current(data);
  }

  @MessagePattern({ cmd: RPC.SET })
  set(
    @Payload()
    data: {
      productId: string;
      actorId: string;
      objectKey: string;
      fileName: string;
      contentType: string;
      size: number;
    },
  ) {
    return this.svc.set(data);
  }

  @MessagePattern({ cmd: RPC.REMOVE })
  remove(@Payload() data: { productId: string; actorId: string }) {
    return this.svc.remove(data);
  }

  /** Gateway yuklashdan oldin — mahsulot va optovik (papka). */
  @MessagePattern({ cmd: RPC.OWNER })
  owner(@Payload() data: { productId: string }) {
    return this.svc.owner(data);
  }
}
