import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ErrorCode,
  ShopStatus,
  WHOLESALER_CHANGE_REQUESTED_EVENT,
  WHOLESALER_CHANGE_REVIEWED_EVENT,
  WholesalerChangeDecision,
  WholesalerChangeKind,
  WholesalerChangeStatus,
  WholesalerDocumentKind,
  WholesalerLegalType,
  WholesalerRecord,
} from '@app/common';
import { CATALOG_DB } from '../database';
import { Category } from '../entities/category.entity';
import { Product } from '../entities/product.entity';
import { ProductVariant } from '../entities/product-variant.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
} from '../entities/pricing.entity';
import { Shop } from '../entities/shop.entity';
import { PricingService } from '../pricing.service';
import { ProductService } from '../product.service';
import { ModerationRulesService } from '../moderation-rules.service';
import {
  BannedItem,
  ModerationCheckItem,
} from '../entities/moderation-rules.entity';
import { WholesalerService } from '../wholesaler.service';
import { WholesalerCabinetService } from './wholesaler-cabinet.service';
import { WholesalerChangeRequestService } from './wholesaler-change-request.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** catalog sxemasiga tegadigan spec’lar bilan bir xil qulf. */
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;

const { REQUISITES, BANK } = WholesalerChangeKind;
const { APPROVE, REJECT } = WholesalerChangeDecision;
const HUGE_ID = '9999999999999999999';
const NEW_ACCOUNT = '20208000405128739001';

interface Seller {
  id: string;
  owner: string;
  tin: string;
  slug: string;
  bankAccount: string;
}

/** Xato: holat va javob tanasi (`message`, `errorCode`, `details`). */
async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    return {
      status: error.getStatus(),
      body: error.getResponse() as {
        message?: string;
        errorCode?: string;
        details?: Array<{ field: string; error: string }>;
      },
    };
  }
  throw new Error('Xato kutilgan edi');
}

/** PostgreSQL xato kodi (23514 — CHECK, 23505 — UNIQUE). */
async function sqlState(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return (
      (error as { driverError?: { code?: string } }).driverError?.code ??
      (error as { code?: string }).code ??
      'unknown'
    );
  }
}

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8) haqiqiy PostgreSQL da: optovik rekvizit va bank hisobini o‘zgartirishni so‘raydi,
 * admin tasdiqlaydi yoki rad etadi; tasdiq `catalog.shop` ga bitta tranzaksiyada yoziladi. Jadval CHECK lari, poyga,
 * ko‘rinishlar (kabinet va admin), best-effort xabarlar.
 */
describeWithPostgres(
  'BE-25 13-tur: optovik rekvizit/bank so‘rovi — catalog (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    let ds: DataSource;
    let wholesalers: WholesalerService;
    let cabinet: WholesalerCabinetService;
    let changes: WholesalerChangeRequestService;
    const emitted: Array<{ pattern: string; data: unknown }> = [];
    const emitter = {
      emit: jest.fn((pattern: string, data: unknown) => {
        emitted.push({ pattern, data });
        return of(undefined);
      }),
    };
    let seq = 0;

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      await lock.query('SELECT pg_advisory_lock($1)', [
        CATALOG_SCHEMA_TEST_LOCK,
      ]);
      await lock.query('DROP SCHEMA IF EXISTS catalog CASCADE');
      await lock.query('CREATE SCHEMA catalog');
      ds = await new DataSource({
        type: 'postgres',
        url,
        schema: 'catalog',
        entities: CATALOG_DB.entities as never,
        migrations: CATALOG_DB.migrations,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();
      const quiet = { emit: () => of(undefined) } as never;
      wholesalers = new WholesalerService(ds.getRepository(Shop));
      const products = new ProductService(
        ds.getRepository(Product),
        ds.getRepository(Shop),
        ds.getRepository(Category),
        ds.getRepository(ProductVariant),
        quiet,
        quiet,
        new ModerationRulesService(
          ds.getRepository(BannedItem),
          ds.getRepository(ModerationCheckItem),
          ds.getRepository(Category),
        ),
      );
      const pricing = new PricingService(
        ds.getRepository(Product),
        ds.getRepository(PricePolicy),
        ds.getRepository(ElchiTariffEntity),
        ds.getRepository(PriceDecision),
      );
      cabinet = new WholesalerCabinetService(
        ds.getRepository(Shop),
        ds.getRepository(Product),
        ds,
        products,
        pricing,
      );
      changes = new WholesalerChangeRequestService(
        ds,
        wholesalers,
        emitter as never,
      );
    }, 120_000);

    afterAll(async () => {
      if (ds?.isInitialized) {
        await ds.query('DROP SCHEMA IF EXISTS catalog CASCADE');
        await ds.destroy();
      }
      await lock?.end();
    });

    beforeEach(() => {
      emitted.length = 0;
      emitter.emit.mockClear();
    });

    /** Admin kiritgan faol optovik (shartnoma bilan) va kabinet egasi. */
    async function seller(): Promise<Seller> {
      seq += 1;
      const tin = String(306_100_000 + seq);
      const bankAccount = `2020800090099900${String(seq).padStart(4, '0')}`;
      const created = await wholesalers.create({
        name: `Optovik ${seq} MChJ`,
        directorName: 'Karimov Akmal',
        legalType: WholesalerLegalType.LEGAL_ENTITY,
        tin,
        bankName: 'Ipotekabank',
        bankAccount,
        bankMfo: '00873',
        contractNumber: `K-2026/${seq}`,
        contractDate: '2026-11-20',
        phone: `+9989011${String(seq).padStart(5, '0')}`,
        address: 'Toshkent, Yunusobod 4',
      });
      const owner = String(9_100 + seq);
      await cabinet.linkOwner({ wholesalerId: created.id, ownerUserId: owner });
      return { id: created.id, owner, tin, slug: created.slug, bankAccount };
    }

    async function document(
      shop: Seller,
      kind = WholesalerDocumentKind.KYC,
      productId: string | null = null,
    ): Promise<string> {
      seq += 1;
      const [row] = (await ds.query(
        `INSERT INTO catalog.wholesaler_document
         (shop_id, kind, product_id, object_key, file_name, content_type, size_bytes, created_by)
       VALUES ($1, $2, $3, $4, $5, 'application/pdf', 1024, $6)
       RETURNING id::text`,
        [
          shop.id,
          kind,
          productId,
          `private/wholesaler/${shop.id}/doc-${seq}.pdf`,
          `hujjat-${seq}.pdf`,
          shop.owner,
        ],
      )) as Array<{ id: string }>;
      return row.id;
    }

    const requisites = (shop: Seller, dto: Record<string, unknown> = {}) =>
      changes.createRequisites({
        ownerUserId: shop.owner,
        dto: {
          name: 'Yangi Nom MChJ',
          directorName: 'Karimov Akmal',
          ...dto,
        } as never,
      });

    const bank = async (shop: Seller, dto: Record<string, unknown> = {}) =>
      changes.prepareBank({
        ownerUserId: shop.owner,
        dto: {
          bankName: 'Kapitalbank',
          bankMfo: '01158',
          bankAccount: NEW_ACCOUNT,
          documentId: dto.documentId ?? (await document(shop)),
          ...dto,
        } as never,
      });

    /** Bank so‘rovi kod bilan tasdiqlangan (`PENDING`). */
    async function pendingBank(shop: Seller) {
      const { requestId } = await bank(shop);
      return changes.confirmBank({ ownerUserId: shop.owner, requestId });
    }

    const row = async (id: string) =>
      (
        (await ds.query(
          `SELECT status, cancel_reason AS "cancelReason", base, requested_by::text AS "requestedBy",
                requested_at AS "requestedAt", decided_by::text AS "decidedBy", decided_at AS "decidedAt",
                dismissed_at AS "dismissedAt", note, code_expires_at AS "codeExpiresAt",
                code_expires_at - created_at AS ttl
           FROM catalog.wholesaler_change_request WHERE id = $1`,
          [id],
        )) as Array<Record<string, unknown>>
      )[0];

    const cabinetView = (shop: Seller) => cabinet.me(shop.owner, true);

    it('jadval: CHECK lar NULL ga chidamli (xom INSERT), tur bo‘yicha bitta ochiq so‘rov — qisman UNIQUE', async () => {
      const shop = await seller();
      const doc = await document(shop);
      const insert = (values: Record<string, unknown>) => {
        const row = {
          shop_id: shop.id,
          kind: 'REQUISITES',
          status: 'PENDING',
          name: 'Nom',
          director_name: 'Rahbar',
          bank_name: null,
          bank_mfo: null,
          bank_account: null,
          document_id: null,
          base: '{}',
          requested_by: shop.owner,
          requested_at: new Date(),
          decided_at: null,
          cancelled_at: null,
          cancel_reason: null,
          dismissed_at: null,
          note: null,
          code_expires_at: null,
          ...values,
        };
        const keys = Object.keys(row);
        return ds.query(
          `INSERT INTO catalog.wholesaler_change_request (${keys.join(', ')})
         VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      const bankRow = {
        kind: 'BANK',
        name: null,
        director_name: null,
        bank_name: 'Kapitalbank',
        bank_mfo: '01158',
        bank_account: NEW_ACCOUNT,
        document_id: doc,
        status: 'CANCELLED',
        cancelled_at: new Date(),
        cancel_reason: 'USER',
      };
      // to‘g‘ri qatorlar o‘tadi (yopilganlari ochiq indeksga kirmaydi)
      expect(
        await sqlState(
          insert({ status: 'REJECTED', decided_at: new Date(), note: 'Sabab' }),
        ),
      ).toBeNull();
      expect(await sqlState(insert(bankRow))).toBeNull();
      for (const bad of [
        { name: null },
        { director_name: null },
        { name: '  ' },
        { address: ' ' },
        { bank_account: NEW_ACCOUNT },
        { status: 'AWAITING_CODE', code_expires_at: new Date() },
        { base: null },
        { requested_at: null },
        { status: 'REJECTED' },
        { status: 'APPROVED', decided_at: null },
        { status: 'CANCELLED', cancelled_at: new Date(), cancel_reason: null },
        { status: 'CANCELLED', cancelled_at: null, cancel_reason: 'USER' },
        { status: 'CANCELLED', cancelled_at: new Date(), cancel_reason: 'X' },
        { dismissed_at: new Date() },
        { note: 'Izoh' },
        { status: 'STRANGE' },
        { kind: 'PHONE' },
        { ...bankRow, bank_account: null },
        { ...bankRow, bank_mfo: null },
        { ...bankRow, bank_name: null },
        { ...bankRow, document_id: null },
        { ...bankRow, bank_mfo: '0115' },
        { ...bankRow, bank_account: '2'.repeat(19) },
        { ...bankRow, name: 'Nom' },
        {
          ...bankRow,
          status: 'AWAITING_CODE',
          cancelled_at: null,
          cancel_reason: null,
        },
      ])
        expect([bad, await sqlState(insert(bad))]).toEqual([bad, '23514']);
      expect(await sqlState(insert({}))).toBeNull();
      // ikkinchi ochiq rekvizit so‘rovi — UNIQUE; bank turi alohida
      expect(await sqlState(insert({}))).toBe('23505');
      expect(
        await sqlState(
          insert({
            ...bankRow,
            status: 'AWAITING_CODE',
            cancelled_at: null,
            cancel_reason: null,
            base: null,
            requested_at: null,
            code_expires_at: new Date(),
          }),
        ),
      ).toBeNull();
    });

    it('rekvizit so‘rovi: PENDING (base, kim, qachon), kabinet va admin ko‘rinishida; ikkinchisi — 409; xabar adminga', async () => {
      const shop = await seller();
      const view = await requisites(shop, { address: 'Toshkent, Chilonzor 5' });
      expect(view).toEqual({
        id: expect.stringMatching(/^\d+$/),
        status: 'PENDING',
        name: 'Yangi Nom MChJ',
        directorName: 'Karimov Akmal',
        address: 'Toshkent, Chilonzor 5',
        file: null,
        fileName: null,
        requestedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        note: null,
        decidedAt: null,
      });
      expect(await row(view.id)).toMatchObject({
        status: 'PENDING',
        requestedBy: shop.owner,
        requestedAt: expect.any(Date),
        base: {
          name: expect.stringMatching(/^Optovik \d+ MChJ$/),
          directorName: 'Karimov Akmal',
          address: 'Toshkent, Yunusobod 4',
        },
      });
      expect(emitted).toEqual([
        {
          pattern: WHOLESALER_CHANGE_REQUESTED_EVENT,
          data: {
            // BE-68: outbox orqali, eventId bilan (qabul qiluvchi takrorni tashlaydi)
            eventId: `wholesaler-change:${view.id}:requested`,
            requestId: view.id,
            wholesalerId: shop.id,
            wholesalerName: expect.stringMatching(/^Optovik \d+ MChJ$/),
            kind: REQUISITES,
            requestedAt: view.requestedAt,
          },
        },
      ]);
      // kabinet: kalitlar doim (bank — null); bayroqsiz `me` (ownWholesaler) — kalitlarsiz, ortiqcha so‘rovsiz
      const profile = await cabinetView(shop);
      expect(profile.requisitesChangeRequest).toEqual(view);
      expect(profile.bankChangeRequest).toBeNull();
      const bare = await cabinet.me(shop.owner);
      expect(bare).not.toHaveProperty('requisitesChangeRequest');
      expect(bare).not.toHaveProperty('bankChangeRequest');
      // admin: PENDING; optovik yozuvi hali eski
      const admin = await wholesalers.get(shop.id);
      expect(admin.requisitesChangeRequest).toEqual(view);
      expect(admin.bankChangeRequest).toBeNull();
      expect(admin.name).toMatch(/^Optovik \d+ MChJ$/);

      await expect(
        failure(requisites(shop, { name: 'Boshqa MChJ' })),
      ).resolves.toEqual({
        status: 409,
        body: {
          message: 'Oldingi so‘rov hali tekshiruvda',
          errorCode: ErrorCode.CHANGE_REQUEST_PENDING,
        },
      });
      // bank so‘rovi — alohida tur, rekvizit so‘rovi to‘sqinlik qilmaydi
      await expect(bank(shop)).resolves.toEqual({
        requestId: expect.any(String),
      });
    });

    it('rekvizit tekshiruvi: o‘zgarishsiz — 400; bir xil qiymat + hujjat — so‘rov; begona/sertifikat hujjat, STIR — 400 details; faol emas — 403', async () => {
      const shop = await seller();
      const other = await seller();
      const current = await wholesalers.get(shop.id);
      const same = { name: current.name, directorName: 'Karimov Akmal' };
      await expect(failure(requisites(shop, same))).resolves.toMatchObject({
        status: 400,
        body: { message: 'Rekvizitlarda o‘zgarish yo‘q' },
      });
      await expect(
        failure(
          requisites(shop, { ...same, address: ' Toshkent, Yunusobod 4 ' }),
        ),
      ).resolves.toMatchObject({ status: 400 });
      const product = await cabinet.createProduct(shop.owner, {
        name: 'Termos 1 l',
        imageUrl: 'https://cdn.example.com/t.jpg',
        basePrice: 140_000,
        affiliateFee: 65_000,
        weightGrams: 450,
        lengthMm: 200,
        widthMm: 120,
        heightMm: 80,
      } as never);
      for (const documentId of [
        await document(other),
        await document(
          shop,
          WholesalerDocumentKind.CERTIFICATE,
          String(product.id),
        ),
        HUGE_ID,
      ])
        await expect(
          failure(requisites(shop, { ...same, documentId })),
        ).resolves.toEqual({
          status: 400,
          body: {
            message: 'Asos hujjat topilmadi — qayta yuklang',
            details: [
              {
                field: 'documentId',
                error: 'Asos hujjat topilmadi — qayta yuklang',
              },
            ],
          },
        });
      await expect(
        failure(requisites(shop, { tin: '305123456' })),
      ).resolves.toMatchObject({
        status: 400,
        body: { details: [{ field: 'tin' }] },
      });
      await expect(
        failure(requisites(shop, { name: ' ' })),
      ).resolves.toMatchObject({
        status: 400,
        body: {
          details: [{ field: 'name', error: 'Kompaniya nomini yozing' }],
        },
      });
      const kyc = await document(shop);
      const view = await requisites(shop, { ...same, documentId: kyc });
      expect(view).toMatchObject({
        name: current.name,
        address: null,
        file: { id: kyc, fileName: expect.stringMatching(/^hujjat-\d+\.pdf$/) },
        fileName: expect.stringMatching(/^hujjat-\d+\.pdf$/),
      });

      // admin to‘xtatgan (gateway tekshiruvidan keyin ham) — qulf ostida 403; egasiz / noto‘g‘ri foydalanuvchi
      await wholesalers.update(other.id, {
        status: ShopStatus.SUSPENDED,
        reason: 'Sertifikat muddati o‘tgan',
      });
      await expect(failure(requisites(other))).resolves.toMatchObject({
        status: 403,
        body: { message: 'Optovik holati SUSPENDED — admin tasdig‘idan keyin' },
      });
      await expect(failure(bank(other))).resolves.toMatchObject({
        status: 403,
      });
      await expect(
        failure(
          changes.createRequisites({
            ownerUserId: '99999',
            dto: same as never,
          }),
        ),
      ).resolves.toMatchObject({ status: 404 });
      await expect(
        failure(
          changes.createRequisites({ ownerUserId: 'x', dto: same as never }),
        ),
      ).resolves.toMatchObject({ status: 403 });
    });

    it('soatlik chegara: bir turda 5 ta so‘rov (har holatdagi qator), 6-si — 429', async () => {
      const shop = await seller();
      for (let i = 0; i < 5; i += 1) {
        const view = await requisites(shop, { name: `Nom ${i}` });
        await changes.cancel({
          ownerUserId: shop.owner,
          kind: REQUISITES,
          requestId: view.id,
        });
      }
      await expect(
        failure(requisites(shop, { name: 'Nom 6' })),
      ).resolves.toEqual({
        status: 429,
        body: {
          message: 'So‘rovlar juda ko‘p — 1 soatdan keyin qayta urining',
          errorCode: ErrorCode.RATE_LIMITED,
        },
      });
      // bank — o‘z chegarasi; bir soatdan eski qatorlar sanalmaydi
      await expect(bank(shop)).resolves.toBeTruthy();
      await ds.query(
        `UPDATE catalog.wholesaler_change_request SET created_at = now() - interval '61 minutes'
        WHERE shop_id = $1 AND kind = $2`,
        [shop.id, REQUISITES],
      );
      await expect(requisites(shop, { name: 'Nom 7' })).resolves.toMatchObject({
        status: 'PENDING',
      });
    });

    it('bank: kod kutilmoqda (ko‘rinmaydi), qayta so‘rash eskisini almashtiradi; hozirgi hisob va begona xat — 400; tasdiqlangach PENDING', async () => {
      const shop = await seller();
      const other = await seller();
      await expect(
        failure(bank(shop, { bankAccount: shop.bankAccount })),
      ).resolves.toEqual({
        status: 400,
        body: {
          message: 'Bu hozirgi hisob — yangisini yozing',
          details: [
            {
              field: 'bankAccount',
              error: 'Bu hozirgi hisob — yangisini yozing',
            },
          ],
        },
      });
      await expect(
        failure(bank(shop, { documentId: await document(other) })),
      ).resolves.toMatchObject({
        status: 400,
        body: {
          details: [
            {
              field: 'documentId',
              error: 'Bank xati topilmadi — qayta yuklang',
            },
          ],
        },
      });
      await expect(
        failure(bank(shop, { documentId: '' })),
      ).resolves.toMatchObject({
        status: 400,
        body: {
          details: [{ field: 'documentId', error: 'Bank xatini yuklang' }],
        },
      });

      const first = await bank(shop);
      const firstRow = await row(first.requestId);
      expect(firstRow).toMatchObject({
        status: 'AWAITING_CODE',
        base: null,
        requestedAt: null,
        codeExpiresAt: expect.any(Date),
      });
      expect(firstRow.ttl).toMatchObject({ minutes: 5 });
      expect(emitted).toEqual([]);
      expect((await cabinetView(shop)).bankChangeRequest).toBeNull();
      expect((await wholesalers.get(shop.id)).bankChangeRequest).toBeNull();

      // frontend «qayta yuborish» — yana POST: eski kutayotgani almashtiriladi
      const second = await bank(shop);
      expect(await row(first.requestId)).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'SUPERSEDED',
      });
      await expect(
        failure(
          changes.preConfirmBank({
            ownerUserId: shop.owner,
            requestId: first.requestId,
          }),
        ),
      ).resolves.toEqual({
        status: 410,
        body: {
          message: 'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
          errorCode: ErrorCode.OTP_EXPIRED,
        },
      });
      await expect(
        failure(
          changes.confirmBank({
            ownerUserId: shop.owner,
            requestId: first.requestId,
          }),
        ),
      ).resolves.toMatchObject({ status: 410 });
      await expect(
        changes.preConfirmBank({
          ownerUserId: shop.owner,
          requestId: second.requestId,
        }),
      ).resolves.toEqual({ state: 'AWAITING_CODE' });
      // begona, noma’lum, juda katta yoki noto‘g‘ri ID, rekvizit so‘rovi ID si — 404 (kod sarflanmaydi)
      const foreignRequisites = await requisites(shop);
      for (const [owner, requestId] of [
        [other.owner, second.requestId],
        [shop.owner, HUGE_ID],
        [shop.owner, 'BC-1'],
        [shop.owner, '0'],
        [shop.owner, foreignRequisites.id],
      ]) {
        await expect(
          failure(changes.preConfirmBank({ ownerUserId: owner, requestId })),
        ).resolves.toEqual({
          status: 404,
          body: expect.objectContaining({ message: 'So‘rov topilmadi' }),
        });
        await expect(
          failure(changes.confirmBank({ ownerUserId: owner, requestId })),
        ).resolves.toMatchObject({ status: 404 });
      }
      emitted.length = 0;

      const view = await changes.confirmBank({
        ownerUserId: shop.owner,
        requestId: second.requestId,
      });
      expect(view).toEqual({
        id: second.requestId,
        status: 'PENDING',
        bankName: 'Kapitalbank',
        bankMfo: '01158',
        bankAccount: NEW_ACCOUNT,
        file: {
          id: expect.any(String),
          fileName: expect.stringMatching(/^hujjat-\d+\.pdf$/),
        },
        fileName: expect.stringMatching(/^hujjat-\d+\.pdf$/),
        requestedAt: expect.any(String),
        note: null,
        decidedAt: null,
      });
      expect(view.fileName).toBe(view.file.fileName);
      expect(await row(second.requestId)).toMatchObject({
        status: 'PENDING',
        base: {
          bankName: 'Ipotekabank',
          bankMfo: '00873',
          bankAccount: shop.bankAccount,
        },
      });
      expect(emitted).toEqual([
        {
          pattern: WHOLESALER_CHANGE_REQUESTED_EVENT,
          data: expect.objectContaining({
            requestId: second.requestId,
            kind: BANK,
          }),
        },
      ]);
      expect(JSON.stringify(emitted)).not.toContain(NEW_ACCOUNT);
      // javob yetmay qolgandagi takror — o‘sha ko‘rinish, xabar qayta ketmaydi
      await expect(
        changes.confirmBank({
          ownerUserId: shop.owner,
          requestId: second.requestId,
        }),
      ).resolves.toEqual(view);
      await expect(
        changes.preConfirmBank({
          ownerUserId: shop.owner,
          requestId: second.requestId,
        }),
      ).resolves.toEqual({ state: 'PENDING', view });
      expect(emitted).toHaveLength(1);
      expect((await cabinetView(shop)).bankChangeRequest).toEqual(view);
      expect((await wholesalers.get(shop.id)).bankChangeRequest).toEqual(view);

      // tekshiruvdagi so‘rov bor — yangisi 409 (SMS ketmaydi); abort tekshiruvdagiga tegmaydi
      await expect(
        failure(bank(shop, { bankAccount: '2'.repeat(20) })),
      ).resolves.toEqual({
        status: 409,
        body: {
          message: 'Oldingi bank so‘rovi hali tekshiruvda',
          errorCode: ErrorCode.CHANGE_REQUEST_PENDING,
        },
      });
      await expect(
        changes.abortBank({
          ownerUserId: shop.owner,
          requestId: second.requestId,
        }),
      ).resolves.toEqual({ aborted: false });
      expect((await row(second.requestId)).status).toBe('PENDING');
    });

    it('bank: kod yuborilmadi — abort (OTP_NOT_SENT); faol emas — tasdiq 403, holat o‘zgarmaydi', async () => {
      const shop = await seller();
      const { requestId } = await bank(shop);
      await expect(
        changes.abortBank({ ownerUserId: '1', requestId }),
      ).resolves.toEqual({ aborted: false });
      await expect(
        changes.abortBank({ ownerUserId: shop.owner, requestId: HUGE_ID }),
      ).resolves.toEqual({ aborted: false });
      await expect(
        changes.abortBank({ ownerUserId: shop.owner, requestId }),
      ).resolves.toEqual({
        aborted: true,
      });
      expect(await row(requestId)).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'OTP_NOT_SENT',
      });
      await expect(
        failure(changes.preConfirmBank({ ownerUserId: shop.owner, requestId })),
      ).resolves.toMatchObject({ status: 410 });

      const again = await bank(shop);
      await wholesalers.update(shop.id, {
        status: ShopStatus.SUSPENDED,
        reason: 'Tekshiruv',
      });
      await expect(
        failure(
          changes.confirmBank({
            ownerUserId: shop.owner,
            requestId: again.requestId,
          }),
        ),
      ).resolves.toMatchObject({ status: 403 });
      expect((await row(again.requestId)).status).toBe('AWAITING_CODE');
      // to‘xtatilgan optovik ham qaytarib oladi
      await expect(
        changes.cancel({
          ownerUserId: shop.owner,
          kind: BANK,
          requestId: again.requestId,
        }),
      ).resolves.toEqual({ id: again.requestId, status: 'CANCELLED' });
      expect(await row(again.requestId)).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'USER',
      });
    });

    it('qaytarib olish: PENDING — CANCELLED (takror — o‘sha); tasdiqlangan — 409; begona, boshqa tur, katta ID — 404', async () => {
      const shop = await seller();
      const other = await seller();
      const view = await requisites(shop);
      const cancel = (
        requestId: string,
        kind = REQUISITES,
        owner = shop.owner,
      ) => changes.cancel({ ownerUserId: owner, kind, requestId });
      for (const [requestId, kind, owner] of [
        [view.id, REQUISITES, other.owner],
        [view.id, BANK, shop.owner],
        [HUGE_ID, REQUISITES, shop.owner],
        ['RQ-1', REQUISITES, shop.owner],
        [view.id, 'PHONE', shop.owner],
      ] as Array<[string, WholesalerChangeKind, string]>)
        await expect(failure(cancel(requestId, kind, owner))).resolves.toEqual({
          status: 404,
          body: expect.objectContaining({ message: 'So‘rov topilmadi' }),
        });
      await expect(cancel(view.id)).resolves.toEqual({
        id: view.id,
        status: 'CANCELLED',
      });
      await expect(cancel(view.id)).resolves.toEqual({
        id: view.id,
        status: 'CANCELLED',
      });
      expect((await cabinetView(shop)).requisitesChangeRequest).toBeNull();

      const approved = await requisites(shop, { name: 'Tasdiqlanadi MChJ' });
      await changes.review({
        wholesalerId: shop.id,
        kind: REQUISITES,
        requestId: approved.id,
        decision: APPROVE,
      });
      await expect(failure(cancel(approved.id))).resolves.toEqual({
        status: 409,
        body: {
          message: 'So‘rov tasdiqlangan — bekor qilib bo‘lmaydi',
          errorCode: ErrorCode.CHANGE_REQUEST_CLOSED,
        },
      });
    });

    it('tasdiq — bank: hisob bitta tranzaksiyada almashadi, to‘lov rekviziti yangisi; audit va xabarda faqat oxirgi 4 raqam', async () => {
      const shop = await seller();
      const view = await pendingBank(shop);
      await expect(
        wholesalers.paymentDetails([shop.id]),
      ).resolves.toMatchObject([
        { bankAccount: shop.bankAccount, bankMfo: '00873' },
      ]);
      emitted.length = 0;
      const result = await changes.review({
        wholesalerId: shop.id,
        kind: BANK,
        requestId: view.id,
        decision: APPROVE,
        actorId: '42',
      });
      expect(result.audit).toEqual({
        requestId: view.id,
        kind: BANK,
        decision: APPROVE,
        note: null,
        fields: [],
        fromLast4: shop.bankAccount.slice(-4),
        toLast4: '9001',
        mfo: '01158',
      });
      const record: WholesalerRecord = result.wholesaler;
      expect(record).toMatchObject({
        id: shop.id,
        bankName: 'Kapitalbank',
        bankMfo: '01158',
        bankAccount: NEW_ACCOUNT,
        bankChangeRequest: null,
        requisitesChangeRequest: null,
      });
      expect(record).toHaveProperty('statusChangedById');
      await expect(
        wholesalers.paymentDetails([shop.id]),
      ).resolves.toMatchObject([
        { bankName: 'Kapitalbank', bankAccount: NEW_ACCOUNT, bankMfo: '01158' },
      ]);
      expect(await row(view.id)).toMatchObject({
        status: 'APPROVED',
        decidedBy: '42',
        decidedAt: expect.any(Date),
        base: { bankAccount: shop.bankAccount },
      });
      expect(emitted).toEqual([
        {
          pattern: WHOLESALER_CHANGE_REVIEWED_EVENT,
          data: {
            eventId: `wholesaler-change:${view.id}:reviewed`,
            requestId: view.id,
            wholesalerId: shop.id,
            ownerUserId: shop.owner,
            kind: BANK,
            decision: APPROVE,
            note: null,
            bankAccountLast4: '9001',
            decidedAt: expect.any(String),
          },
        },
      ]);
      expect(JSON.stringify(emitted)).not.toContain(NEW_ACCOUNT);
      // tasdiqlangan — kabinetda ko‘rinmaydi; ikkinchi qaror — 409
      expect((await cabinetView(shop)).bankChangeRequest).toBeNull();
      await expect(
        failure(
          changes.review({
            wholesalerId: shop.id,
            kind: BANK,
            requestId: view.id,
            decision: REJECT,
          }),
        ),
      ).resolves.toEqual({
        status: 409,
        body: {
          message: 'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan',
          errorCode: ErrorCode.CHANGE_REQUEST_CLOSED,
        },
      });
    });

    it('tasdiq — rekvizit: manzil so‘ralmagan bo‘lsa o‘zgarmaydi, slug va STIR hech qachon; audit — o‘zgargan maydonlar', async () => {
      const shop = await seller();
      const view = await requisites(shop, {
        name: 'Gadget Trade Group MChJ',
        directorName: 'Aliyev Bobur',
      });
      const result = await changes.review({
        wholesalerId: shop.id,
        kind: REQUISITES,
        requestId: view.id,
        decision: APPROVE,
        note: '  Guvohnoma bilan mos  ',
      });
      expect(result.audit).toEqual({
        requestId: view.id,
        kind: REQUISITES,
        decision: APPROVE,
        note: 'Guvohnoma bilan mos',
        fields: ['name', 'directorName'],
        fromLast4: null,
        toLast4: null,
        mfo: null,
      });
      expect(result.wholesaler).toMatchObject({
        name: 'Gadget Trade Group MChJ',
        directorName: 'Aliyev Bobur',
        address: 'Toshkent, Yunusobod 4',
        slug: shop.slug,
        tin: shop.tin,
        requisitesChangeRequest: null,
      });
      const withAddress = await requisites(shop, {
        name: 'Gadget Trade Group MChJ',
        directorName: 'Aliyev Bobur',
        address: 'Samarqand, Registon 1',
      });
      const second = await changes.review({
        wholesalerId: shop.id,
        kind: REQUISITES,
        requestId: withAddress.id,
        decision: APPROVE,
      });
      expect(second.audit.fields).toEqual(['address']);
      expect(second.wholesaler).toMatchObject({
        address: 'Samarqand, Registon 1',
        slug: shop.slug,
      });
    });

    it('rad: optovik yozuvi o‘zgarmaydi, izoh kabinetda (30 kun, yopilguncha yoki yangisigacha); admin ko‘rinishida yo‘q', async () => {
      const shop = await seller();
      const view = await requisites(shop);
      const before = await wholesalers.get(shop.id);
      emitted.length = 0;
      const result = await changes.review({
        wholesalerId: shop.id,
        kind: REQUISITES,
        requestId: view.id,
        decision: REJECT,
        note: 'Guvohnoma o‘qilmaydi',
        actorId: 'not-a-number',
      });
      expect(result.wholesaler).toMatchObject({
        name: before.name,
        requisitesChangeRequest: null,
      });
      expect(await row(view.id)).toMatchObject({
        status: 'REJECTED',
        decidedBy: null,
        note: 'Guvohnoma o‘qilmaydi',
      });
      expect(emitted).toEqual([
        {
          pattern: WHOLESALER_CHANGE_REVIEWED_EVENT,
          data: expect.objectContaining({
            decision: REJECT,
            kind: REQUISITES,
            note: 'Guvohnoma o‘qilmaydi',
            bankAccountLast4: null,
          }),
        },
      ]);
      const rejected = (await cabinetView(shop)).requisitesChangeRequest;
      expect(rejected).toEqual({
        ...view,
        status: 'REJECTED',
        note: 'Guvohnoma o‘qilmaydi',
        decidedAt: expect.stringMatching(/^\d{4}-/),
      });
      expect(
        (await wholesalers.get(shop.id)).requisitesChangeRequest,
      ).toBeNull();

      // yangi so‘rov — eski rad etilgani yopiladi; yangisini qaytarib olsa ham eskisi qaytmaydi
      const next = await requisites(shop, { name: 'Ikkinchi urinish MChJ' });
      expect((await cabinetView(shop)).requisitesChangeRequest).toMatchObject({
        id: next.id,
        status: 'PENDING',
      });
      expect((await row(view.id)).dismissedAt).toEqual(expect.any(Date));
      await changes.cancel({
        ownerUserId: shop.owner,
        kind: REQUISITES,
        requestId: next.id,
      });
      expect((await cabinetView(shop)).requisitesChangeRequest).toBeNull();

      // DELETE rad etilganni yopadi (holat REJECTED qoladi), takror — o‘sha
      const third = await requisites(shop, { name: 'Uchinchi MChJ' });
      await changes.review({
        wholesalerId: shop.id,
        kind: REQUISITES,
        requestId: third.id,
        decision: REJECT,
      });
      expect((await cabinetView(shop)).requisitesChangeRequest).toMatchObject({
        id: third.id,
        status: 'REJECTED',
        note: null,
      });
      for (let i = 0; i < 2; i += 1)
        await expect(
          changes.cancel({
            ownerUserId: shop.owner,
            kind: REQUISITES,
            requestId: third.id,
          }),
        ).resolves.toEqual({ id: third.id, status: 'REJECTED' });
      expect((await cabinetView(shop)).requisitesChangeRequest).toBeNull();

      // 30 kundan eski rad — kabinetda ko‘rinmaydi [taklif]
      const bankView = await pendingBank(shop);
      await changes.review({
        wholesalerId: shop.id,
        kind: BANK,
        requestId: bankView.id,
        decision: REJECT,
        note: 'Muhr yo‘q',
      });
      expect((await cabinetView(shop)).bankChangeRequest).toMatchObject({
        status: 'REJECTED',
        note: 'Muhr yo‘q',
      });
      await ds.query(
        `UPDATE catalog.wholesaler_change_request SET decided_at = now() - interval '31 days' WHERE id = $1`,
        [bankView.id],
      );
      expect((await cabinetView(shop)).bankChangeRequest).toBeNull();
    });

    it('qaror tekshiruvi: noto‘g‘ri qaror/izoh — 400; boshqa tur, boshqa optovik, katta ID — 404; so‘rovdan keyin admin o‘zgartirgan — 409', async () => {
      const shop = await seller();
      const other = await seller();
      const view = await pendingBank(shop);
      const review = (input: Record<string, unknown>) =>
        changes.review({
          wholesalerId: shop.id,
          kind: BANK,
          requestId: view.id,
          decision: APPROVE,
          ...input,
        } as never);
      await expect(
        failure(review({ decision: 'REQUEST_DOCUMENTS' })),
      ).resolves.toMatchObject({
        status: 400,
        body: { details: [{ field: 'decision' }] },
      });
      await expect(
        failure(review({ note: 'x'.repeat(1001) })),
      ).resolves.toMatchObject({
        status: 400,
        body: {
          details: [{ field: 'note', error: 'Izoh 1000 belgidan oshmasin' }],
        },
      });
      for (const input of [
        { kind: REQUISITES },
        { wholesalerId: other.id },
        { requestId: HUGE_ID },
        { kind: 'PHONE' },
      ])
        await expect(failure(review(input))).resolves.toEqual({
          status: 404,
          body: expect.objectContaining({ message: 'So‘rov topilmadi' }),
        });
      for (const wholesalerId of [HUGE_ID, '0', 'abc'])
        await expect(failure(review({ wholesalerId }))).resolves.toEqual({
          status: 404,
          body: expect.objectContaining({ message: 'Optovik topilmadi' }),
        });

      // admin PATCH bilan hisobni tuzatdi — tasdiq uni jimgina ustidan yozmaydi
      await wholesalers.update(shop.id, {
        bankAccount: '30208000900000000001',
      });
      await expect(failure(review({}))).resolves.toEqual({
        status: 409,
        body: {
          message:
            'Rekvizit so‘rovdan keyin o‘zgargan — rad eting, optovik qayta so‘rasin',
          errorCode: ErrorCode.CHANGE_REQUEST_STALE,
        },
      });
      expect((await row(view.id)).status).toBe('PENDING');
      await expect(review({ decision: REJECT })).resolves.toMatchObject({
        audit: { decision: REJECT, fromLast4: shop.bankAccount.slice(-4) },
      });
      expect((await wholesalers.get(shop.id)).bankAccount).toBe(
        '30208000900000000001',
      );

      // rekvizit: so‘ralmagan manzilni admin o‘zgartirgani tasdiqqa to‘sqinlik qilmaydi, nomni o‘zgartirgani — qiladi
      const req = await requisites(shop);
      await wholesalers.update(shop.id, { address: 'Admin tuzatgan manzil' });
      await expect(
        changes.review({
          wholesalerId: shop.id,
          kind: REQUISITES,
          requestId: req.id,
          decision: APPROVE,
        }),
      ).resolves.toMatchObject({
        wholesaler: {
          name: 'Yangi Nom MChJ',
          address: 'Admin tuzatgan manzil',
        },
      });
      const renamed = await requisites(shop, { name: 'Yana bir nom MChJ' });
      await wholesalers.update(shop.id, { name: 'Admin tuzatgan nom' });
      await expect(
        failure(
          changes.review({
            wholesalerId: shop.id,
            kind: REQUISITES,
            requestId: renamed.id,
            decision: APPROVE,
          }),
        ),
      ).resolves.toMatchObject({
        status: 409,
        body: { errorCode: ErrorCode.CHANGE_REQUEST_STALE },
      });
    });

    it('poyga: ikki bir vaqtdagi so‘rovdan biri o‘tadi, ikkinchisi 409; qaror va qaytarib olish — biri yutadi, ikkinchisi 409', async () => {
      const shop = await seller();
      const results = await Promise.allSettled([
        requisites(shop, { name: 'Birinchi MChJ' }),
        requisites(shop, { name: 'Ikkinchi MChJ' }),
        requisites(shop, { name: 'Uchinchi MChJ' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected'))
        expect((r as PromiseRejectedResult).reason).toMatchObject({
          status: 409,
        });

      const open = (await cabinetView(shop)).requisitesChangeRequest!;
      const race = await Promise.allSettled([
        changes.review({
          wholesalerId: shop.id,
          kind: REQUISITES,
          requestId: open.id,
          decision: APPROVE,
        }),
        changes.cancel({
          ownerUserId: shop.owner,
          kind: REQUISITES,
          requestId: open.id,
        }),
      ]);
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (race.find((r) => r.status === 'rejected') as PromiseRejectedResult)
          .reason,
      ).toMatchObject({
        status: 409,
      });
      const final = (await row(open.id)).status;
      expect([
        WholesalerChangeStatus.APPROVED,
        WholesalerChangeStatus.CANCELLED,
      ]).toContain(final);

      // bank: bir vaqtdagi qayta so‘rashlar — oxirida bitta kod kutayotgan so‘rov
      const doc = await document(shop);
      await Promise.all([1, 2, 3].map(() => bank(shop, { documentId: doc })));
      const [{ count }] = (await ds.query(
        `SELECT COUNT(*)::int AS count FROM catalog.wholesaler_change_request
        WHERE shop_id = $1 AND kind = 'BANK' AND status = 'AWAITING_CODE'`,
        [shop.id],
      )) as Array<{ count: number }>;
      expect(count).toBe(1);
    });

    it('navbat xatosi yoki tashlangan istisno so‘rovni buzmaydi — xabar outboxda kutadi (BE-68)', async () => {
      const shop = await seller();
      for (const broken of [
        { emit: () => throwError(() => new Error('RabbitMQ yo‘q')) },
        {
          emit: () => {
            throw new Error('ulanish yo‘q');
          },
        },
      ]) {
        const service = new WholesalerChangeRequestService(
          ds,
          wholesalers,
          broken as never,
        );
        const view = await service.createRequisites({
          ownerUserId: shop.owner,
          dto: {
            name: 'Xabarsiz MChJ',
            directorName: 'Karimov Akmal',
          } as never,
        });
        await expect(
          service.review({
            wholesalerId: shop.id,
            kind: REQUISITES,
            requestId: view.id,
            decision: REJECT,
          }),
        ).resolves.toMatchObject({ audit: { decision: REJECT } });
        // relay keyin yuboradi
        expect(
          await ds.query(
            `SELECT event_type AS "eventType", status FROM catalog.outbox_event
              WHERE aggregate_type = 'wholesaler_change_request' AND aggregate_id = $1 ORDER BY id`,
            [view.id],
          ),
        ).toEqual([
          { eventType: WHOLESALER_CHANGE_REQUESTED_EVENT, status: 'PENDING' },
          { eventType: WHOLESALER_CHANGE_REVIEWED_EVENT, status: 'PENDING' },
        ]);
      }
    });

    it('ko‘rinishlar: admin ro‘yxati sahifaga bitta so‘rov bilan, har yozuvda kalitlar; kabinet javoblari (ro‘yxat, shartnoma) — kalitlar bilan', async () => {
      const a = await seller();
      const b = await seller();
      const req = await requisites(a);
      const bankView = await pendingBank(b);
      const spy = jest.spyOn(ds.manager, 'query');
      const page = await wholesalers.list({ limit: 100 });
      expect(
        spy.mock.calls.filter(([sql]) =>
          String(sql).includes('wholesaler_change_request'),
        ),
      ).toHaveLength(1);
      spy.mockRestore();
      expect(page.items.length).toBeGreaterThan(2);
      const byId = new Map(page.items.map((item) => [item.id, item]));
      expect(byId.get(a.id)).toMatchObject({
        requisitesChangeRequest: req,
        bankChangeRequest: null,
      });
      expect(byId.get(b.id)).toMatchObject({
        requisitesChangeRequest: null,
        bankChangeRequest: bankView,
      });
      for (const item of page.items) {
        expect(item).toHaveProperty('requisitesChangeRequest');
        expect(item).toHaveProperty('bankChangeRequest');
      }
      // admin PATCH javobi va kabinet egasini bog‘lash javobi ham
      await expect(
        wholesalers.update(a.id, { description: 'Izoh' }),
      ).resolves.toMatchObject({
        requisitesChangeRequest: req,
      });
      await expect(
        cabinet.linkOwner({ wholesalerId: b.id, ownerUserId: b.owner }),
      ).resolves.toMatchObject({ bankChangeRequest: bankView });
      // kabinet: shartnoma imzosi javobi (frontend profil keshiga yozadi)
      await expect(
        cabinet.acceptContract({
          ownerUserId: a.owner,
          contractVersion: '1.0',
        }),
      ).resolves.toMatchObject({
        requisitesChangeRequest: req,
        bankChangeRequest: null,
      });
      // o‘zi ro‘yxatdan o‘tgan yangi optovik — kalitlar null
      const self = await cabinet.selfRegister({
        name: 'O‘zi MChJ',
        legalType: WholesalerLegalType.LEGAL_ENTITY,
        tin: '306199999',
        bankName: 'Ipotekabank',
        bankAccount: '20208000900999099999',
        bankMfo: '00873',
        ownerUserId: '9999',
        phone: '+998901119999',
        contractVersion: '1.0',
      } as never);
      expect(self).toMatchObject({
        requisitesChangeRequest: null,
        bankChangeRequest: null,
      });
      // shartnoma PDF uchun profil — so‘rovsiz
      const pdf = await cabinet.profile(await cabinet.byId(a.id));
      expect(pdf).not.toHaveProperty('requisitesChangeRequest');
    });

    it('kirish raqami almashdi: optovik telefoni faqat eski kirish raqamiga teng bo‘lsa yangilanadi', async () => {
      const shop = await seller();
      const current = (await wholesalers.get(shop.id)).phone!;
      await expect(
        changes.loginPhoneChanged({
          ownerUserId: shop.owner,
          oldPhone: '+998900000001',
          newPhone: '+998900000002',
        }),
      ).resolves.toEqual({ updated: false });
      expect((await wholesalers.get(shop.id)).phone).toBe(current);
      await expect(
        changes.loginPhoneChanged({
          ownerUserId: shop.owner,
          oldPhone: current,
          newPhone: '+998935550011',
        }),
      ).resolves.toEqual({ updated: true });
      expect((await wholesalers.get(shop.id)).phone).toBe('+998935550011');
      await expect(
        failure(
          changes.loginPhoneChanged({
            ownerUserId: shop.owner,
            oldPhone: 'x',
            newPhone: '+998935550011',
          }),
        ),
      ).resolves.toMatchObject({ status: 400 });
    });
  },
);
