import { RmqRecord, Serializer } from '@nestjs/microservices';
import { REQUEST_ID_HEADER, RequestContext } from '../context/request-context';
import { detachRequestId } from '../outbox/outbox-request-id';

interface Packet {
  pattern?: unknown;
  data?: unknown;
  id?: string;
}

type RecordOptions = RmqRecord['options'];

/**
 * BE-73: har chiquvchi RMQ xabariga so‘rov ID si (`x-request-id` sarlavhasi) — `rmqOptions` orqali hamma klientda.
 * Ustuvorlik: outbox hodisasi bilan saqlangan ID, keyin joriy kontekst. Xabar tanasi o‘zgarmaydi (payload shartnomasi
 * avvalgidek). Nest’ning o‘z `RmqRecordSerializer` i kabi `RmqRecord` ni ham ochadi.
 */
export class RequestIdSerializer implements Serializer<
  Packet,
  Packet & { options?: RecordOptions }
> {
  serialize(packet: Packet): Packet & { options?: RecordOptions } {
    const record = packet.data instanceof RmqRecord ? packet.data : null;
    const { payload, requestId = RequestContext.requestId() } = detachRequestId(
      record ? record.data : packet.data,
    );
    const options = record?.options;
    if (!requestId)
      return { ...packet, data: payload, ...(options ? { options } : {}) };
    return {
      ...packet,
      data: payload,
      options: {
        ...options,
        headers: { [REQUEST_ID_HEADER]: requestId, ...options?.headers },
      },
    };
  }
}
