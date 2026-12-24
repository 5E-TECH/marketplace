import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { toPlainText } from '../text/plain-text';
import { BANNER_SORT_ORDER_MAX, ReorderBannerItemDto } from './banner.dto';
import { IsLeadBigintId } from './lead.dto';
import { StorefrontProductDto } from './storefront.dto';

/**
 * BE-136 (SAYT-1, DZ-09 bosh-3; FE-55, SF-11): bosh sahifadagi mavzuli to‘plamlar — admin nomi, mahsulotlari va
 * tartibini kiritadi, sayt ochiq yo‘ldan oladi.
 */
export const COLLECTION_RPC = {
  ADMIN_LIST: 'content.collections.admin-list',
  CREATE: 'content.collections.create',
  UPDATE: 'content.collections.update',
  REORDER: 'content.collections.reorder',
  REMOVE: 'content.collections.remove',
  /** Ochiq: bosh sahifa bloklari. */
  STOREFRONT_LIST: 'storefront.collections.list',
} as const;

/** Chegaralar [taklif]: jami to‘plam, bitta to‘plamdagi mahsulot, saytda birga chiqadigan to‘plam va undagi mahsulot. */
export const MAX_COLLECTIONS = 50;
export const MAX_COLLECTION_PRODUCTS = 50;
export const STOREFRONT_COLLECTION_LIMIT = 10;
export const STOREFRONT_COLLECTION_PRODUCTS = 12;

/** Qiymat yuborilgan bo‘lsa (`null` ham) tekshiriladi — majburiy ustunga `null` 500 emas, 400. */
const isProvided = (_: unknown, value: unknown) => value !== undefined;

export class CreateCollectionDto {
  @ApiProperty({ example: 'Qish uchun', maxLength: 120 })
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['12', '15'],
    maxItems: MAX_COLLECTION_PRODUCTS,
    description:
      'Mahsulotlar ko‘rsatish tartibida. Sotuvda bo‘lmagani saqlanadi, lekin saytda chiqmaydi',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_COLLECTION_PRODUCTS)
  @ArrayUnique({ message: 'Bir mahsulot ikki marta berilgan' })
  @IsLeadBigintId('productIds elementi', { each: true })
  productIds?: string[];

  @ApiPropertyOptional({
    example: 10,
    default: 0,
    minimum: 0,
    maximum: BANNER_SORT_ORDER_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(BANNER_SORT_ORDER_MAX)
  sortOrder?: number;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** Faqat yuborilgan maydonlar o‘zgaradi; `productIds` yuborilsa — ro‘yxat to‘liq almashadi. */
export class UpdateCollectionDto {
  @ApiPropertyOptional({ example: 'Qish uchun', maxLength: 120 })
  @ValidateIf(isProvided)
  @Transform(toPlainText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['12', '15'],
    maxItems: MAX_COLLECTION_PRODUCTS,
    description: 'Yangi to‘liq ro‘yxat, ko‘rsatish tartibida',
  })
  @ValidateIf(isProvided)
  @IsArray()
  @ArrayMaxSize(MAX_COLLECTION_PRODUCTS)
  @ArrayUnique({ message: 'Bir mahsulot ikki marta berilgan' })
  @IsLeadBigintId('productIds elementi', { each: true })
  productIds?: string[];

  @ApiPropertyOptional({
    example: 10,
    minimum: 0,
    maximum: BANNER_SORT_ORDER_MAX,
  })
  @ValidateIf(isProvided)
  @IsInt()
  @Min(0)
  @Max(BANNER_SORT_ORDER_MAX)
  sortOrder?: number;

  @ApiPropertyOptional({ example: true })
  @ValidateIf(isProvided)
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderCollectionsDto {
  @ApiProperty({
    type: [ReorderBannerItemDto],
    minItems: 1,
    maxItems: MAX_COLLECTIONS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COLLECTIONS)
  @ValidateNested({ each: true })
  @Type(() => ReorderBannerItemDto)
  items: ReorderBannerItemDto[];
}

/** Admin ro‘yxatidagi to‘plam mahsuloti. */
export class CollectionProductDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: 'Simsiz quloqchin X1' }) name: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'https://elchimarket.uz/media/p/12-1.webp',
  })
  imageUrl: string | null;
  @ApiProperty({
    example: true,
    description:
      'Saytda sotuvda (sotuvdan olinmagan, narxi tasdiqlangan). `false` — to‘plamda saqlanadi, saytda chiqmaydi',
  })
  onSite: boolean;
}

export class CollectionDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ example: 'Qish uchun' }) title: string;
  @ApiProperty({ example: 10 }) sortOrder: number;
  @ApiProperty({ example: true }) isActive: boolean;
  @ApiProperty({ type: [CollectionProductDto] })
  products: CollectionProductDto[];
  @ApiProperty({
    example: true,
    description:
      'Faol va kamida bitta mahsuloti saytda sotuvda — bo‘sh to‘plam saytda chiqmaydi',
  })
  isVisible: boolean;
  @ApiProperty({ type: String, example: '2026-12-24T10:00:00.000Z' })
  createdAt: Date | string;
  @ApiProperty({ type: String, example: '2026-12-24T10:00:00.000Z' })
  updatedAt: Date | string;
}

export class DeleteCollectionResultDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ example: true }) deleted: boolean;
}

/** Bosh sahifa bloki — ochiq. */
export class StorefrontCollectionDto {
  @ApiProperty({ example: '3' }) id: string;
  @ApiProperty({ example: 'Qish uchun' }) title: string;
  @ApiProperty({
    type: [StorefrontProductDto],
    description: `Faqat sotuvdagilar, admin tartibida, ${STOREFRONT_COLLECTION_PRODUCTS} tagacha`,
  })
  products: StorefrontProductDto[];
  @ApiProperty({
    example: 18,
    description:
      'To‘plamdagi sotuvdagi mahsulotlar jami. «Hammasini ko‘rish» — `GET /storefront/products?collectionId=`',
  })
  total: number;
}
