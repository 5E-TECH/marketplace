import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ProductDto } from './product.dto';

/**
 * BE-144 (OPT-2, ADM-1; ega 2026-12-27 «Ha, admin ham yuklasin»): admin optovik tovariga sertifikat yuklaydi va olib
 * tashlaydi. Yangi jadval yo‘q — BE-30 `catalog.wholesaler_document` (`CERTIFICATE`, `product_id`) va yopiq joy
 * `private/wholesaler/<optovik>/`; optovik ham o‘z kabinetida ko‘radi. Shakl — FrontEnd `docs/api-taklif/fe-25-admin-optovik.md` §10.
 */
export const PRODUCT_CERTIFICATE_RPC = {
  /** catalog: yozuv (oldingisi «olib tashlangan» bo‘ladi) → joriy sertifikat */
  SET: 'catalog.product.certificate.set',
  /** catalog: joriy sertifikatni olib tashlash → olib tashlangan yozuvlar soni */
  REMOVE: 'catalog.product.certificate.remove',
  /** catalog: joriy sertifikat yoki null */
  GET: 'catalog.product.certificate.get',
  /** catalog: mahsulot va uning optoviki — gateway faylni shu optovik papkasiga yuklaydi */
  OWNER: 'catalog.product.certificate.owner',
  /** gateway → file-service: yopiq joyga (`private/wholesaler/<optovik>/…`) */
  STORE_FILE: 'file.product-certificate.store',
  REMOVE_FILE: 'file.product-certificate.remove',
} as const;

/** Multipart matn maydoni (fayl — `file`). */
export class UploadProductCertificateDto {
  @ApiPropertyOptional({
    example: 'Muvofiqlik sertifikati, 2027-yilgacha',
    maxLength: 200,
    description: 'Izoh — faqat auditga yoziladi',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(200)
  note?: string;
}

/** catalog javobi: joriy sertifikat yozuvi (`wholesaler_document` qatori). */
export interface ProductCertificateRecord {
  documentId: string;
  productId: string;
  wholesalerId: string;
  fileName: string;
  contentType: string;
  size: number;
  uploadedAt: string;
}

export class ProductCertificateDto {
  @ApiProperty({ example: 'sertifikat.pdf' }) name: string;
  @ApiProperty({
    example: '/api/v1/signed-files/eyJ0IjoiZG9jIn0.abc',
    description: '10 daqiqalik imzolangan havola (BE-30)',
  })
  url: string;
  @ApiProperty({ type: String, format: 'date-time' }) uploadedAt: string;
}

export class ProductWithCertificateDto extends ProductDto {
  @ApiProperty({
    type: ProductCertificateDto,
    nullable: true,
    description: 'BE-144: joriy sertifikat (yopiq fayl) yoki null',
  })
  certificate: ProductCertificateDto | null;
}
