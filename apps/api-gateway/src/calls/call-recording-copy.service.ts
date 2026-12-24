import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CallRecordingSource,
  decryptRecording,
  MinioRecordingStore,
  parseRecordingKey,
  RECORDING_STORE,
  RecordingKey,
  RecordingObjectStore,
  sha256Hex,
} from '@app/common';

type StoredCopy = NonNullable<CallRecordingSource['copy']>;

/**
 * BE-52 (T6 «Yozuv»): nizoli yozuvning o‘z nusxasini o‘qish — yopiq MinIO dan, kalit bilan ochib, sha256 ni bazadagi
 * (provayder fayli) xesh bilan solishtirib. Mos kelmasa — berilmaydi (fayl buzilgan yoki almashtirilgan).
 */
@Injectable()
export class CallRecordingCopyService {
  private readonly logger = new Logger(CallRecordingCopyService.name);
  private readonly key: RecordingKey | null;
  private store: RecordingObjectStore | null;

  constructor(
    private readonly config: ConfigService,
    @Optional() @Inject(RECORDING_STORE) store?: RecordingObjectStore,
  ) {
    this.key = parseRecordingKey(
      config.get<string>('CALL_RECORDING_ENCRYPTION_KEY'),
    );
    this.store = store ?? null;
  }

  async load(callId: string, copy: StoredCopy): Promise<Buffer> {
    if (!this.key || this.key.version !== copy.keyVersion)
      throw new ServiceUnavailableException(
        'Yozuv nusxasini ochish kaliti sozlanmagan',
      );
    let payload: Buffer | null;
    try {
      payload = await this.objects().get(copy.objectKey);
    } catch (error) {
      this.logger.error(
        `Yozuv nusxasi o‘qilmadi (qo‘ng‘iroq ${callId}): ${(error as Error)?.message}`,
      );
      throw new BadGatewayException('Yozuv nusxasi o‘qilmadi');
    }
    if (!payload) {
      this.logger.error(`Yozuv nusxasi MinIO da yo‘q (qo‘ng‘iroq ${callId})`);
      throw new BadGatewayException('Yozuv nusxasi topilmadi');
    }
    let plain: Buffer;
    try {
      plain = decryptRecording(payload, this.key, callId);
    } catch (error) {
      this.logger.error(
        `Yozuv nusxasi ochilmadi (qo‘ng‘iroq ${callId}): ${(error as Error)?.message}`,
      );
      throw new BadGatewayException('Yozuv nusxasi buzilgan');
    }
    if (plain.length !== copy.sizeBytes || sha256Hex(plain) !== copy.sha256) {
      this.logger.error(`Yozuv nusxasi xeshi mos emas (qo‘ng‘iroq ${callId})`);
      throw new BadGatewayException('Yozuv nusxasi buzilgan');
    }
    return plain;
  }

  private objects(): RecordingObjectStore {
    this.store ??= new MinioRecordingStore(this.config);
    return this.store;
  }
}
