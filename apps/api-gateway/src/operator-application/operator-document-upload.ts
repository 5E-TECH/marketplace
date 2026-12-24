import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable, of } from 'rxjs';
import {
  OPERATOR_APPLICATION_RPC as RPC,
  OperatorDocumentFile,
  PRIVATE_DOCUMENT_MAX_BYTES,
  sendRpc,
} from '@app/common';
import {
  type SignedActUpload,
  translateSignedActUploadError,
} from '../warehouse/signed-act-upload';
import { disputeRpcDeadline } from '../wholesaler-cabinet/dispute-uploads';

const MulterFile = FileInterceptor('file', {
  limits: {
    // busboy chegaraga teng faylni ham kesadi — aynan 10 MB o‘tsin (ortig‘ini `checkSignedActUpload` rad etadi)
    fileSize: PRIVATE_DOCUMENT_MAX_BYTES + 1,
    files: 1,
    // ism, familiya, STIR va bir nechta ortiqchasi — ular ValidationPipe da «should not exist» bo‘lsin
    fields: 6,
    fieldSize: 1024,
  },
});

/** BE-80: guvohnoma (`file`) va matn maydonlari; multipart xatolari imzolangan akt yuklashidagidek o‘zbekcha 400. */
@Injectable()
export class OperatorDocumentInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new MulterFile();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      await this.multer.intercept(context, { handle: () => of(undefined) });
    } catch (error) {
      throw translateSignedActUploadError(error);
    }
    return next.handle();
  }
}

/** Yopiq joyga (`private/operator-applications/<operator>/…`); shaxsiy hujjat navbatda diskka yozilmaydi. */
export function storeOperatorDocument(
  files: ClientProxy,
  operatorId: string,
  upload: SignedActUpload,
): Promise<OperatorDocumentFile> {
  return sendRpc<OperatorDocumentFile>(
    files,
    { cmd: RPC.STORE_FILE },
    new RmqRecordBuilder({
      operatorId,
      fileName: upload.fileName,
      base64: upload.buffer.toString('base64'),
      deadline: disputeRpcDeadline(),
    })
      .setOptions({ persistent: false })
      .build(),
  );
}
