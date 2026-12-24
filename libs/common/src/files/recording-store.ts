import { ConfigService } from '@nestjs/config';
import { Client } from 'minio';
import { Readable } from 'stream';

/**
 * BE-52: nizoli qo‘ng‘iroq yozuvining shifrlangan nusxasi uchun yopiq saqlash (MinIO). Alohida bucket [taklif]:
 * ochiq siyosatli media bucketidan ajratilgan — ochiq havola yo‘q, faqat lead-service yozadi va gateway o‘qiydi.
 * Testlarda — `MemoryRecordingStore`.
 */
export const RECORDING_STORE = Symbol('RECORDING_STORE');
export const DEFAULT_RECORDING_BUCKET = 'call-recordings';

export interface RecordingObjectStore {
  put(key: string, body: Buffer): Promise<void>;
  /** Yo‘q bo‘lsa — null. */
  get(key: string): Promise<Buffer | null>;
  /** Yo‘q bo‘lsa ham xato emas. */
  remove(key: string): Promise<void>;
}

export class MinioRecordingStore implements RecordingObjectStore {
  private readonly client: Client;
  private readonly bucket: string;
  private ready: Promise<void> | null = null;

  constructor(config: ConfigService) {
    this.client = new Client({
      endPoint: config.getOrThrow<string>('MINIO_ENDPOINT'),
      port: Number(config.getOrThrow<number>('MINIO_PORT')),
      useSSL: config.get<boolean>('MINIO_USE_SSL', false),
      region: config.get<string>('MINIO_REGION', 'us-east-1'),
      accessKey: config.getOrThrow<string>('MINIO_ACCESS_KEY'),
      secretKey: config.getOrThrow<string>('MINIO_SECRET_KEY'),
    });
    this.bucket =
      config.get<string>('CALL_RECORDING_BUCKET')?.trim() ||
      DEFAULT_RECORDING_BUCKET;
  }

  async put(key: string, body: Buffer): Promise<void> {
    await this.ensureBucket();
    await this.client.putObject(this.bucket, key, body, body.length, {
      'Content-Type': 'application/octet-stream',
    });
  }

  async get(key: string): Promise<Buffer | null> {
    let stream: Readable;
    try {
      stream = await this.client.getObject(this.bucket, key);
    } catch (error) {
      if ((error as { code?: string })?.code === 'NoSuchKey') return null;
      throw error;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks);
  }

  async remove(key: string): Promise<void> {
    await this.client.removeObject(this.bucket, key);
  }

  private ensureBucket(): Promise<void> {
    this.ready ??= (async () => {
      if (!(await this.client.bucketExists(this.bucket)))
        await this.client.makeBucket(this.bucket);
    })().catch((error) => {
      this.ready = null;
      throw error;
    });
    return this.ready;
  }
}

/** Testlar uchun (MinIO siz). */
export class MemoryRecordingStore implements RecordingObjectStore {
  readonly objects = new Map<string, Buffer>();

  put(key: string, body: Buffer): Promise<void> {
    this.objects.set(key, Buffer.from(body));
    return Promise.resolve();
  }

  get(key: string): Promise<Buffer | null> {
    const body = this.objects.get(key);
    return Promise.resolve(body ? Buffer.from(body) : null);
  }

  remove(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}
