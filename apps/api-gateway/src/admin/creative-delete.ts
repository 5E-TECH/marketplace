import { Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { CREATIVE_RPC, sendRpc } from '@app/common';

export interface DeletedCreative {
  id: string;
  objectKey: string;
  type?: string;
}

/**
 * Kreativni o‘chirish (BE-08): katalogda o‘chadi — offerdan chiqadi, keyin MinIO dagi fayli. Fayl o‘chmasa ham kreativ
 * o‘chgan bo‘ladi (kalit logda, qo‘lda tozalanadi). Admin kreativlar bo‘limi (FE-12) va mijoz shikoyatini yopish
 * (BE-67) bir yo‘l bilan o‘chiradi. Katalog xatosi (404 — topilmadi yoki allaqachon o‘chirilgan) chaqiruvchiga qaytadi.
 */
export async function deleteCreative(
  catalog: ClientProxy,
  files: ClientProxy,
  input: { productId: string; creativeId: string },
  logger: Logger,
): Promise<DeletedCreative> {
  const deleted = await sendRpc<DeletedCreative>(
    catalog,
    { cmd: CREATIVE_RPC.DELETE },
    input,
  );
  await removeCreativeFile(files, deleted.objectKey, logger);
  return deleted;
}

export async function removeCreativeFile(
  files: ClientProxy,
  objectKey: string,
  logger: Logger,
): Promise<void> {
  await sendRpc(files, { cmd: CREATIVE_RPC.REMOVE }, { objectKey }).catch(
    (error) =>
      // kreativ yozuvida kalit qoladi — qo‘lda tozalash uchun logda
      logger.warn(
        `Kreativ fayli o‘chirilmadi (${objectKey}): ${(error as Error)?.message}`,
      ),
  );
}
