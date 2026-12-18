import { ArgumentsHost } from '@nestjs/common';
import { Client } from 'pg';
import { firstValueFrom, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AttentionVariant,
  InboundShipmentDto,
  PRIVATE_DOCUMENT_MAX_BYTES,
  RpcHttpExceptionFilter,
  UserNamesClient,
  WHOLESALER_RETURN_ACT_FILE_FOLDER,
  WholesalerReturnActDto,
  WholesalerReturnActStatus,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
import { INVENTORY_DB } from './database';
import { InboundService } from './inbound.service';
import { WholesalerReturnController } from './wholesaler-return.controller';
import { WholesalerReturnDocumentsService } from './wholesaler-return-documents.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import { WholesalerStockService } from './wholesaler-stock.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** inbound, attention, qoldiq va so‘rov integration spec’lari bilan bir qulf — bitta `inventory` sxemasi. */
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const W = '35';
const OTHER_W = '36';
const ACTOR = '61';
const WAREHOUSE_ACTOR = '62';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const UUID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const inDays = (days: number) => {
  const today = new Date().toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Tashkent',
  });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const variantOf = (productId: string) => String(Number(productId) + 800);
const VARIANTS: AttentionVariant[] = ['11', '12', '13'].map((productId) => ({
  wholesalerId: W,
  productId,
  productName: `Mahsulot ${productId}`,
  variantId: variantOf(productId),
  sku: `SKU-${productId}`,
  onSale: true,
}));
const idOf = (number: string) => number.replace(/^[A-Z]+-0*/, '');

/**
 * BE-57 (§4.5, §4.7, R13, R15) haqiqiy PostgreSQL da, RPC qo‘llovchilari (controller) orqali: akt PDF — optovik
 * kabineti o‘z akti (imzo kutayotgan va topshirilgan — TC8), boshqa optovik, bekor qilingan va yo‘q akt — 404 (TC5);
 * imzoli skan — tekshiruv (404/409) va yozish (400 fayl, 409, 503 muddat, takror yetkazilgan buyruq).
 */
describeWithPostgres(
  'BE-57: OT-akt hujjatlari — PDF va imzoli skan (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let inbound: InboundService;
    let returns: WholesalerReturnService;
    let documents: WholesalerReturnDocumentsService;
    let controller: WholesalerReturnController;
    const catalog = {
      send: jest.fn(
        (pattern: { cmd: string }, data: Record<string, unknown>) => {
          if (pattern.cmd === 'catalog.inventory.products')
            return of(
              (data.productIds as string[]).map((productId) => ({
                productId,
                productName: `Mahsulot ${productId}`,
                variantId: variantOf(productId),
                sku: `SKU-${productId}`,
                barcode: null,
                wholesalerId: W,
                isBad: false,
              })),
            );
          if (pattern.cmd === 'catalog.wholesaler.admin-get')
            return of({
              name: 'Gadget Trade MChJ',
              tin: '301234567',
              contractNumber: 'K-12',
              contractDate: '2026-11-01',
            });
          throw new Error(`kutilmagan katalog so‘rovi: ${pattern.cmd}`);
        },
      ),
    };
    const names = new UserNamesClient({
      send: jest.fn(() =>
        of([
          { id: ACTOR, name: 'Jasur Toshmatov', role: 'WAREHOUSE' },
          { id: WAREHOUSE_ACTOR, name: 'Akmal Karimov', role: 'WAREHOUSE' },
        ]),
      ),
    } as never);

    const receive = async (
      productId: string,
      defective: number,
    ): Promise<InboundShipmentDto> => {
      const declared = await inbound.declare({
        wholesalerId: W,
        expectedAt: inDays(1),
        items: [{ productId, quantity: 5 }],
        actorId: ACTOR,
      });
      return inbound.receive({
        id: declared.id,
        items: declared.items.map((item) => ({
          itemId: item.id,
          receivedQty: 5,
          defectiveQty: defective,
          cell: 'A-01',
        })),
        actorId: ACTOR,
      });
    };
    /** Brakli postavka va unga imzo kutayotgan akt. */
    const awaitingAct = async (productId: string) => {
      const shipment = await receive(productId, 2);
      return returns.createAct({
        wholesalerId: W,
        lineIds: [`RCV-${shipment.items[0].id}`],
        actorId: ACTOR,
        variants: VARIANTS,
      });
    };
    const handOver = async (act: WholesalerReturnActDto) =>
      (
        await returns.handoverAct({
          id: act.id,
          representative: 'Karimov Akmal',
          proxyNo: '17/12',
          scans: [{ barcode: act.lines[0].barcode, quantity: 2 }],
          actorId: WAREHOUSE_ACTOR,
        })
      ).act;
    const pdfText = async (input: { id: string; wholesalerId?: string }) => {
      const file = await controller.actPdf(input);
      expect(file).toMatchObject({
        fileName: `optovikka-topshirish-akti_${input.id}.pdf`,
        contentType: 'application/pdf',
      });
      return inspectPdf(Buffer.from(file.base64, 'base64')).text;
    };
    /** RPC filtri orqali gateway’ga yetadigan xato (status va xabar). */
    const rpcError = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => {
          throw new Error('xato kutilgan edi');
        },
        (e: unknown) => e,
      );
      return (await firstValueFrom(
        new RpcHttpExceptionFilter().catch(error as never, {} as ArgumentsHost),
      ).catch((e: unknown) => e)) as Record<string, unknown>;
    };
    const keyOf = (actId: string, uuid = UUID, ext = 'pdf') =>
      `${WHOLESALER_RETURN_ACT_FILE_FOLDER}/${actId}/${uuid}.${ext}`;
    const attach = (
      act: Pick<WholesalerReturnActDto, 'id'>,
      over: Record<string, unknown> = {},
    ) =>
      controller.signedAttach({
        id: act.id,
        objectKey: keyOf(idOf(act.id)),
        fileName: 'OT-imzoli.pdf',
        contentType: 'application/pdf',
        size: 182_044,
        actorId: WAREHOUSE_ACTOR,
        deadline: Date.now() + 60_000,
        ...over,
      });
    const signedColumns = async (act: Pick<WholesalerReturnActDto, 'id'>) =>
      (
        (await ds.query(
          `SELECT signed_object_key AS "objectKey", signed_file_name AS "fileName",
                  signed_content_type AS "contentType", signed_size AS size, signed_by::text AS "signedBy",
                  signed_at AS "signedAt"
             FROM inventory.wholesaler_return_act WHERE id = $1`,
          [idOf(act.id)],
        )) as Array<Record<string, unknown>>
      )[0];

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        INVENTORY_SCHEMA_TEST_LOCK,
      ]);
      await lock.query('DROP SCHEMA IF EXISTS inventory CASCADE');
      await lock.query('CREATE SCHEMA inventory');
      ds = await new DataSource({
        type: 'postgres',
        url,
        schema: 'inventory',
        entities: INVENTORY_DB.entities as never,
        migrations: INVENTORY_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      inbound = new InboundService(
        ds,
        catalog as never,
        { emit: jest.fn(() => of(undefined)) } as never,
      );
      const stock = new WholesalerStockService(ds);
      returns = new WholesalerReturnService(ds, stock);
      documents = new WholesalerReturnDocumentsService(
        ds,
        catalog as never,
        names,
      );
      controller = new WholesalerReturnController(
        returns,
        {} as never,
        documents,
      );
    }, 300_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS inventory CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    it('TC8 / TC5: o‘z akti PDF — imzo kutayotganda va topshirilganda; boshqa optovik, bekor qilingan, yo‘q va noto‘g‘ri — 404 «Akt topilmadi»', async () => {
      const act = await awaitingAct('11');

      // TC8: kabinet — imzo kutayotgan akt, vakil va ishonchnoma bo‘sh chiziq
      const awaiting = await pdfText({ id: act.id, wholesalerId: W });
      expect(awaiting).toContain(
        `Tovarni optovikka topshirish akti No ${act.id}`,
      );
      expect(awaiting).toContain('Imzo kutilmoqda');
      expect(awaiting).toContain(
        'Optovik (komitent): Gadget Trade MChJ, STIR 301234567',
      );
      expect(awaiting).toContain('Tuzdi: Jasur T., omborchi');
      expect(awaiting).toContain(
        'Qabul qildi — optovik vakili (F.I.Sh.): ________________',
      );
      expect(awaiting).toContain('Jami: 2 dona (brak 2, qaytarib olish 0)');
      // ombor (`wholesalerId` siz) — o‘sha hujjat; `OT-0001` ko‘rinishi ham
      expect(await pdfText({ id: act.id })).toContain('Imzo kutilmoqda');
      await expect(
        controller.actPdf({ id: `OT-${'0'.repeat(3)}${idOf(act.id)}` }),
      ).resolves.toMatchObject({ contentType: 'application/pdf' });

      // TC5: boshqa optovik, yo‘q, noto‘g‘ri — 404 (borligi oshkor bo‘lmaydi)
      for (const input of [
        { id: act.id, wholesalerId: OTHER_W },
        { id: act.id, wholesalerId: 'x' },
        { id: 'OT-999999', wholesalerId: W },
        { id: 'OT-999999' },
        { id: 'BA-000001', wholesalerId: W },
        { id: '' },
      ])
        expect(await rpcError(controller.actPdf(input))).toMatchObject({
          statusCode: 404,
          message: 'Akt topilmadi',
        });

      // TC8: topshirilgan — vakil va ishonchnoma yozilgan
      await handOver(act);
      const handed = await pdfText({ id: act.id, wholesalerId: W });
      expect(handed).toContain('Topshirildi: ');
      expect(handed).toContain(
        'Qabul qildi — optovik vakili (F.I.Sh.): Karimov Akmal',
      );
      expect(handed).toContain('Ishonchnoma №: 17/12   Imzo: ________________');
      expect(handed).toContain(
        'Topshirdi — ombor: Akmal K., omborchi   ________________   Muhr o‘rni',
      );
      expect(handed).not.toMatch(/#\d/);
      expect(
        await rpcError(
          controller.actPdf({ id: act.id, wholesalerId: OTHER_W }),
        ),
      ).toMatchObject({ statusCode: 404, message: 'Akt topilmadi' });

      // bekor qilingan — kabinetda ham, omborda ham 404
      const cancelled = await awaitingAct('12');
      await returns.cancelAct({ id: cancelled.id, actorId: ACTOR });
      for (const input of [
        { id: cancelled.id, wholesalerId: W },
        { id: cancelled.id },
      ])
        expect(await rpcError(controller.actPdf(input))).toMatchObject({
          statusCode: 404,
          message: 'Akt topilmadi',
        });
    });

    it('R13: imzoli skan — tekshiruv 404/409; yozish: noto‘g‘ri fayl 400, muddat o‘tgan 503, to‘g‘risi saqlanadi, takror yetkazilgan — o‘sha akt, boshqa skan — 409', async () => {
      const act = await awaitingAct('13');

      // tekshiruv: yo‘q — 404; topshirilmagan — 409
      expect(
        await rpcError(controller.signedCheck({ id: 'OT-999999' })),
      ).toMatchObject({ statusCode: 404, message: 'Akt topilmadi' });
      expect(
        await rpcError(controller.signedCheck({ id: act.id })),
      ).toMatchObject({ statusCode: 409, message: 'Akt hali topshirilmagan' });
      expect(await rpcError(attach(act))).toMatchObject({
        statusCode: 409,
        message: 'Akt hali topshirilmagan',
      });

      await handOver(act);
      await expect(controller.signedCheck({ id: act.id })).resolves.toEqual({
        actId: idOf(act.id),
        number: act.id,
      });

      // fayl ma’lumoti noto‘g‘ri — 400 details[file], hech narsa yozilmaydi
      for (const over of [
        { objectKey: keyOf('999999') },
        { objectKey: keyOf(idOf(act.id), UUID, 'gif') },
        { objectKey: `private/inbound-disputes/${idOf(act.id)}/${UUID}.pdf` },
        { contentType: 'image/png' },
        { contentType: 'text/plain' },
        { size: 0 },
        { size: PRIVATE_DOCUMENT_MAX_BYTES + 1 },
        { size: '10' },
        { fileName: '   ' },
        { fileName: 'akt\u0085.pdf' },
        { fileName: 'a'.repeat(256) },
      ])
        expect(await rpcError(attach(act, over))).toMatchObject({
          statusCode: 400,
          message: 'Fayl ma’lumoti noto‘g‘ri',
          details: [{ field: 'file', error: 'Fayl ma’lumoti noto‘g‘ri' }],
        });
      expect(await rpcError(attach(act, { actorId: 'x' }))).toMatchObject({
        statusCode: 400,
      });

      // muddat o‘tgan buyruq — 503, yozilmaydi (gateway faylni o‘chiradi)
      expect(
        await rpcError(attach(act, { deadline: Date.now() - 1 })),
      ).toMatchObject({ statusCode: 503 });
      expect((await signedColumns(act)).objectKey).toBeNull();

      // to‘g‘ri skan — saqlanadi, akt ko‘rinishida signedScan
      const signed = await attach(act);
      expect(signed.status).toBe(WholesalerReturnActStatus.HANDED);
      expect(signed.signedScan).toEqual({
        fileName: 'OT-imzoli.pdf',
        contentType: 'application/pdf',
        size: 182_044,
        uploadedAt: expect.any(Date),
      });
      expect(typeof signed.signedScan!.size).toBe('number');
      const stored = await signedColumns(act);
      expect(stored).toMatchObject({
        objectKey: keyOf(idOf(act.id)),
        fileName: 'OT-imzoli.pdf',
        contentType: 'application/pdf',
        size: 182_044,
        signedBy: WAREHOUSE_ACTOR,
      });

      // takror yetkazilgan buyruq (o‘sha kalit) — 409 emas, o‘sha akt (muddat o‘tgan bo‘lsa ham)
      await expect(
        attach(act, { deadline: Date.now() - 1 }),
      ).resolves.toMatchObject({
        id: act.id,
        signedScan: { fileName: 'OT-imzoli.pdf' },
      });
      // skan o‘zgarmas: boshqa kalit — 409, tekshiruv ham 409
      expect(
        await rpcError(
          attach(act, {
            objectKey: keyOf(idOf(act.id), UUID2, 'png'),
            contentType: 'image/png',
          }),
        ),
      ).toMatchObject({
        statusCode: 409,
        message: 'Imzolangan akt allaqachon yuklangan',
      });
      expect(
        await rpcError(controller.signedCheck({ id: act.id })),
      ).toMatchObject({
        statusCode: 409,
        message: 'Imzolangan akt allaqachon yuklangan',
      });
      expect(await signedColumns(act)).toEqual(stored);

      // bekor qilingan akt — topshirilmagan
      const cancelled = await awaitingAct('11');
      await returns.cancelAct({ id: cancelled.id, actorId: ACTOR });
      expect(
        await rpcError(controller.signedCheck({ id: cancelled.id })),
      ).toMatchObject({ statusCode: 409, message: 'Akt hali topshirilmagan' });
    });
  },
);
