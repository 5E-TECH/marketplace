import {
  PRIVATE_DOCUMENT_TYPES,
  type PrivateDocumentContentType,
} from '../dto/wholesaler-cabinet.dto';

/**
 * Yopiq hujjat turi fayl tarkibidan (bosh baytlar), brauzer aytgan MIME va nomdan emas: PDF — `%PDF-`, JPEG — FF D8 FF,
 * PNG — imzosi. file-service va gateway (saqlashdan oldingi tekshiruv) bitta qoida bilan ishlaydi.
 */
export function signatureMatches(
  head: Buffer,
  contentType: PrivateDocumentContentType,
): boolean {
  if (contentType === 'application/pdf')
    return head.length >= 5 && head.toString('ascii', 0, 5) === '%PDF-';
  if (contentType === 'image/jpeg')
    return (
      head.length >= 3 &&
      head[0] === 0xff &&
      head[1] === 0xd8 &&
      head[2] === 0xff
    );
  return (
    head.length >= 8 &&
    head
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  );
}

/** PDF, JPEG yoki PNG — bosh baytlardan; boshqa (GIF, HTML, qisqa bufer) — null. */
export function privateDocumentTypeOf(
  head: Buffer,
): PrivateDocumentContentType | null {
  return (
    PRIVATE_DOCUMENT_TYPES.find((type) => signatureMatches(head, type)) ?? null
  );
}
