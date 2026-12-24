import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Res,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiForbiddenResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AFFILIATE_AUTH_RPC,
  IgnoreAuthCookie,
  INBOUND_DISPUTE_RPC,
  InboundDisputeFileRecord,
  LegalDocumentDto,
  LegalDocumentType,
  OPERATOR_APPLICATION_RPC,
  OperatorDocumentFile,
  Public,
  RETURN_PHOTO_RPC,
  RmqClient,
  sendRpc,
  WHOLESALER_CABINET_RPC as RPC,
  WholesalerDocumentRecord,
  WholesalerProfileDto,
} from '@app/common';
import { labelPdf } from '../orders/label-pdf';
import { SIGNED_FILES_PATH, SignedLinkService } from './signed-link';

/**
 * BE-30 (TC4): yopiq hujjat faqat imzolangan havola bilan — imzosiz, buzilgan yoki muddati o‘tgan havola — 403.
 * Kirish talab qilinmaydi (havolaning o‘zi ruxsat), shuning uchun keshlanmaydi va boshqa saytga yuborilmaydi.
 *
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz fayli (`dispute-file`) — egalik havola berilganda tekshirilgan
 * (optovik — o‘z postavkasi, xodim — rol), bu yerda faqat fayl ID si bilan.
 */
@ApiTags('files')
@Controller(SIGNED_FILES_PATH)
export class SignedFilesController {
  constructor(
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Inject(RmqClient.FILE) private readonly files: ClientProxy,
    @Inject(RmqClient.CHECKOUT) private readonly checkout: ClientProxy,
    private readonly links: SignedLinkService,
    @Inject(RmqClient.INVENTORY) private readonly inventory: ClientProxy,
  ) {}

  @Public()
  @IgnoreAuthCookie()
  @Get(':token')
  @ApiOperation({ summary: 'Yopiq hujjat (imzolangan havola, 10 daqiqa)' })
  @ApiProduces('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
  @ApiForbiddenResponse({
    description: 'Imzosiz, buzilgan yoki muddati o‘tgan havola',
  })
  async get(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const target = this.links.verify(token);
    if (!target)
      throw new ForbiddenException('Havola imzosiz yoki muddati o‘tgan');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (target.t === 'contract') {
      const wholesaler = await sendRpc<WholesalerProfileDto>(
        this.catalog,
        { cmd: 'catalog.wholesaler.admin-get' },
        { id: target.w },
      );
      if (!wholesaler.contractVersion)
        throw new ForbiddenException('Elektron shartnoma yo‘q');
      // optovik qabul qilgan versiya matni (keyin yangi versiya e’lon qilingan bo‘lsa ham)
      const contract = await sendRpc<LegalDocumentDto>(
        this.identity,
        { cmd: AFFILIATE_AUTH_RPC.LEGAL_GET },
        {
          type: LegalDocumentType.WHOLESALER_CONTRACT,
          version: wholesaler.contractVersion,
        },
      );
      const pdf = await sendRpc<{
        fileName: string;
        contentType: string;
        base64: string;
      }>(
        this.catalog,
        { cmd: RPC.CONTRACT_PDF },
        { wholesalerId: target.w, contract },
      );
      return labelPdf(res, { ...pdf, fileName: safeFileName(pdf.fileName) });
    }
    if (target.t === 'return-photo') {
      const photo = await sendRpc<{ id: string; objectKey: string }>(
        this.checkout,
        { cmd: RETURN_PHOTO_RPC.GET },
        { photoId: target.id },
      );
      const file = await sendRpc<{ contentType: string; base64: string }>(
        this.files,
        { cmd: RPC.PRIVATE_GET },
        { objectKey: photo.objectKey },
      );
      return labelPdf(res, {
        fileName: `qaytarish-rasm-${photo.id}${EXTENSION[file.contentType] ?? ''}`,
        contentType: file.contentType,
        base64: file.base64,
      });
    }
    if (target.t === 'dispute-file') {
      const record = await sendRpc<InboundDisputeFileRecord>(
        this.inventory,
        { cmd: INBOUND_DISPUTE_RPC.FILE_GET },
        { fileId: target.id },
      );
      const file = await sendRpc<{ contentType: string; base64: string }>(
        this.files,
        { cmd: RPC.PRIVATE_GET },
        { objectKey: record.objectKey },
      );
      // tur — inventory yozuvidan (file-service saqlashda baytlardan aniqlagan: PDF, JPEG, PNG), nom — kengaytmasiz
      const contentType = EXTENSION[record.contentType]
        ? record.contentType
        : file.contentType;
      return labelPdf(res, {
        fileName: `${safeFileName(String(record.fileName ?? '').replace(/\.[^.]*$/, ''))}${EXTENSION[contentType] ?? ''}`,
        contentType,
        base64: file.base64,
      });
    }
    if (target.t === 'operator-doc') {
      // BE-80: egalik va audit havola berilganda; tur — saqlangan yozuvdan (file-service baytlardan aniqlagan)
      const record = await sendRpc<OperatorDocumentFile>(
        this.identity,
        { cmd: OPERATOR_APPLICATION_RPC.FILE },
        { id: target.id },
      );
      const file = await sendRpc<{ contentType: string; base64: string }>(
        this.files,
        { cmd: RPC.PRIVATE_GET },
        { objectKey: record.objectKey },
      );
      return labelPdf(res, {
        fileName: `${safeFileName(record.fileName.replace(/\.[^.]*$/, ''))}${EXTENSION[record.contentType] ?? ''}`,
        contentType: record.contentType,
        base64: file.base64,
      });
    }
    const doc = await sendRpc<WholesalerDocumentRecord>(
      this.catalog,
      { cmd: RPC.DOCUMENT_GET },
      { id: target.id },
    );
    const file = await sendRpc<{ contentType: string; base64: string }>(
      this.files,
      { cmd: RPC.PRIVATE_GET },
      { objectKey: doc.objectKey },
    );
    return labelPdf(res, {
      // kengaytma saqlangan turdan (foydalanuvchi nomidagi «.html» emas)
      fileName: `${safeFileName(doc.fileName.replace(/\.[^.]*$/, ''))}${EXTENSION[file.contentType] ?? ''}`,
      contentType: file.contentType,
      base64: file.base64,
    });
  }
}

const EXTENSION: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

/** Content-Disposition uchun — faqat ASCII xavfsiz belgilar. */
export function safeFileName(name: string): string {
  return (
    String(name ?? '')
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 120) || 'hujjat'
  );
}
