import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProductStatus, Role, ShopStatus } from '@app/common';
import { of } from 'rxjs';
import { OfferScriptsGate } from './offer-scripts.gate';
import { ProductService } from './product.service';

describe('ProductService', () => {
  let productRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let shopRepo: { findOne: jest.Mock; createQueryBuilder: jest.Mock };
  let categoryRepo: { findOne: jest.Mock };
  let variantRepo: { create: jest.Mock; save: jest.Mock };
  let service: ProductService;
  let searchClient: { emit: jest.Mock };
  let notificationClient: { emit: jest.Mock };
  // BE-64: tekshiruv ro‘yxati alohida (moderation-rules.service.spec.ts); bu yerda har doim o‘tadi
  let rules: { assertChecklist: jest.Mock; recordCheck: jest.Mock };

  beforeEach(() => {
    productRepo = {
      findOne: jest.fn(),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ id: value.id ?? '10', ...value })),
      createQueryBuilder: jest.fn(),
    };
    // BE-25: admin amallari mahsulotni `select: false` ustunlar (kim o‘zgartirgani, kiritgani) bilan query builder
    // orqali o‘qiydi — mock findOne natijasini beradi (ro‘yxat testlari o‘z builder ini qo‘yadi)
    productRepo.createQueryBuilder.mockImplementation(() => {
      const qb: Record<string, unknown> = {};
      for (const method of ['leftJoinAndSelect', 'addSelect', 'where'])
        qb[method] = () => qb;
      qb.getOne = () => productRepo.findOne();
      return qb;
    });
    shopRepo = { findOne: jest.fn(), createQueryBuilder: jest.fn() };
    // Optovik rekvizitlari `select: false` — servis ularni query builder bilan o‘qiydi; mock findOne natijasini beradi
    shopRepo.createQueryBuilder.mockImplementation(() => {
      const qb: Record<string, unknown> = {};
      qb.select = () => qb;
      qb.addSelect = () => qb;
      qb.where = () => qb;
      qb.getOne = () => shopRepo.findOne();
      return qb;
    });
    categoryRepo = { findOne: jest.fn() };
    variantRepo = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ id: '100', ...value })),
    };
    searchClient = { emit: jest.fn(() => of(undefined)) };
    notificationClient = { emit: jest.fn(() => of(undefined)) };
    rules = {
      assertChecklist: jest.fn(async () => ({ isBad: false, items: [] })),
      recordCheck: jest.fn(async () => undefined),
    };
    service = new ProductService(
      productRepo as any,
      shopRepo as any,
      categoryRepo as any,
      variantRepo as any,
      searchClient as any,
      notificationClient as any,
      rules as any,
    );
  });

  // BE-07: og‘irlik, o‘lchamlar va bazaviy narx majburiy; optovikda shartnoma (OPT-1)
  const PHYS = {
    basePrice: 140000,
    weightGrams: 450,
    lengthMm: 200,
    widthMm: 120,
    heightMm: 80,
  };
  const CONTRACT = { contractNumber: 'K-2026/014', contractDate: '2026-11-20' };

  it('BE-07 TC1: yangi mahsulot PENDING_REVIEW — qidiruvga va sotuvga chiqmaydi', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      name: 'Ali Market',
      status: ShopStatus.ACTIVE,
      isDeleted: false,
      ...CONTRACT,
    });
    productRepo.findOne.mockResolvedValue(null);

    await service.create('42', {
      name: 'Telefon',
      imageUrl: 'http://minio/telefon.jpg',
      ...PHYS,
    });

    expect(productRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: ProductStatus.PENDING_REVIEW }),
    );
    expect(searchClient.emit).toHaveBeenCalledWith(
      'catalog.product.changed',
      expect.objectContaining({ productId: '10', active: false }),
    );
    expect(searchClient.emit.mock.calls[0][1]).not.toHaveProperty('shopName');
  });

  it('seller uchun slug va ownership bilan mahsulot yaratadi; narx berilmasa — bazaviy narx', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      ...CONTRACT,
    });
    categoryRepo.findOne.mockResolvedValue({ id: '3', isActive: true });
    productRepo.findOne.mockResolvedValue(null);

    await service.create('42', {
      name: 'O‘yin telefoni',
      categoryId: '3',
      imageUrl: 'http://minio/oyin-telefoni.jpg',
      ...PHYS,
    });

    expect(productRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: '5',
        ownerUserId: '42',
        slug: 'oyin-telefoni',
        price: 140000,
        basePrice: 140000,
        weightGrams: 450,
        lengthMm: 200,
        widthMm: 120,
        heightMm: 80,
        cpaEnabled: true,
        isBad: false,
        status: ProductStatus.PENDING_REVIEW,
      }),
    );
    expect(variantRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        productId: '10',
        sku: 'PRODUCT-10-DEFAULT',
        name: 'Default',
        price: null,
        isActive: true,
      }),
    );
    expect(variantRepo.save).toHaveBeenCalledTimes(1);
  });

  it('BE-07 TC4: slug global — boshqa optovikda ham band bo‘lsa yangi slug', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      ...CONTRACT,
    });
    productRepo.findOne
      .mockResolvedValueOnce({ id: '1', shopId: '77', slug: 'iphone' })
      .mockResolvedValueOnce(null);

    await service.create('42', {
      name: 'iPhone',
      imageUrl: 'http://minio/iphone.jpg',
      ...PHYS,
    });

    expect(productRepo.findOne).toHaveBeenNthCalledWith(1, {
      where: { slug: 'iphone' },
    });
    expect(productRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'iphone-2' }),
    );
  });

  it('mavjud bo‘lmagan kategoriya bilan yaratishni bloklaydi', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      ...CONTRACT,
    });
    categoryRepo.findOne.mockResolvedValue(null);

    await expect(
      service.create('42', {
        name: 'Telefon',
        categoryId: '404',
        imageUrl: 'http://minio/telefon.jpg',
        ...PHYS,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(productRepo.save).not.toHaveBeenCalled();
  });

  it('rasmsiz mahsulot yaratishni 400 bilan bloklaydi', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      ...CONTRACT,
    });
    productRepo.findOne.mockResolvedValue(null);

    await expect(
      service.create('42', { name: 'Telefon', ...PHYS }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(productRepo.save).not.toHaveBeenCalled();
  });

  it.each(['weightGrams', 'lengthMm', 'widthMm', 'heightMm'] as const)(
    'BE-07 TC3: %s siz mahsulot saqlanmaydi — 400',
    async (field) => {
      shopRepo.findOne.mockResolvedValue({
        id: '5',
        ownerUserId: '42',
        ...CONTRACT,
      });
      productRepo.findOne.mockResolvedValue(null);
      const dto = { name: 'Telefon', imageUrl: 'http://minio/t.jpg', ...PHYS };
      delete (dto as Record<string, unknown>)[field];
      await expect(service.create('42', dto as never)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(productRepo.save).not.toHaveBeenCalled();
    },
  );

  it('BE-07 OPT-1: shartnomasiz optovikka mahsulot qo‘shib bo‘lmaydi — 409', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '9',
      ownerUserId: null,
      isDeleted: false,
      contractNumber: null,
      contractDate: null,
    });
    await expect(
      service.adminCreate('9', {
        wholesalerId: '9',
        name: 'Telefon',
        imageUrl: 'http://minio/t.jpg',
        ...PHYS,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(productRepo.save).not.toHaveBeenCalled();
  });

  it('gallerydagi birinchi yaroqli rasmni asosiy rasm qiladi', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      ownerUserId: '42',
      ...CONTRACT,
    });
    productRepo.findOne.mockResolvedValue(null);

    await service.create('42', {
      name: 'Telefon',
      images: ['  ', ' http://minio/telefon.jpg '],
      ...PHYS,
    });

    expect(productRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: 'http://minio/telefon.jpg',
        images: ['http://minio/telefon.jpg'],
      }),
    );
  });

  it('BE-07 TC1/TC5/TC7: admin foydalanuvchisiz optovik nomidan mahsulot qo‘shadi, BAD belgisi bilan', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '9',
      ownerUserId: null,
      name: 'Gadget Trade',
      isDeleted: false,
      ...CONTRACT,
    });
    productRepo.findOne.mockResolvedValue(null);

    await service.adminCreate('9', {
      wholesalerId: '9',
      name: 'Telefon',
      imageUrl: 'https://cdn.example.com/telefon.jpg',
      affiliateFee: 65000,
      isBad: true,
      ...PHYS,
    });

    expect(productRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: '9',
        ownerUserId: null,
        name: 'Telefon',
        affiliateFee: 65000,
        isBad: true,
        status: ProductStatus.PENDING_REVIEW,
      }),
    );
  });

  it('BE-25 (FE-23 §4, FE-25 §9): yaratishda yuborilgan va holat vaqti, kim kiritgani (rol JWT dan); noma’lum rol yoki ID — null', async () => {
    shopRepo.findOne.mockResolvedValue({
      id: '9',
      ownerUserId: null,
      name: 'Gadget Trade',
      isDeleted: false,
      ...CONTRACT,
    });
    productRepo.findOne.mockResolvedValue(null);
    const dto = {
      wholesalerId: '9',
      name: 'Telefon',
      imageUrl: 'https://cdn.example.com/telefon.jpg',
      ...PHYS,
    };
    const created = await service.adminCreate('9', dto, {
      id: '7',
      role: Role.SUPERADMIN,
    });
    expect(created).toMatchObject({
      createdById: '7',
      createdByRole: Role.SUPERADMIN,
      statusChangedById: null,
    });
    expect(created.submittedAt).toBeInstanceOf(Date);
    expect(created.statusChangedAt).toEqual(created.submittedAt);

    const unknown = await service.adminCreate('9', dto, {
      id: 'abc',
      role: 'ROOT',
    });
    expect(unknown).toMatchObject({ createdById: null, createdByRole: null });
  });

  describe('BE-07: moderatsiya', () => {
    const pending = (over: Record<string, unknown> = {}) => ({
      id: '10',
      shopId: '9',
      name: 'Telefon',
      slug: 'telefon',
      status: ProductStatus.PENDING_REVIEW,
      isBlocked: false,
      isDeleted: false,
      cpaEnabled: true,
      isBad: false,
      moderationNote: null,
      mxikCode: '08517001001000000',
      packageCode: '1500012',
      ...PHYS,
      ...over,
    });
    beforeEach(() => {
      shopRepo.findOne.mockResolvedValue({
        id: '9',
        name: 'Gadget Trade',
        status: ShopStatus.ACTIVE,
        isDeleted: false,
        tin: '305123456',
        ...CONTRACT,
      });
      (variantRepo as any).count = jest.fn(async () => 1);
    });

    it('TC2: tasdiq — ACTIVE, qidiruvga chiqadi', async () => {
      productRepo.findOne.mockResolvedValue(pending());
      const saved = await service.adminApprove('10', '3');
      expect(saved).toMatchObject({
        status: ProductStatus.ACTIVE,
        moderationNote: null,
        // BE-25: holat tarixi — kim va qachon
        statusChangedById: '3',
        statusChangedAt: expect.any(Date),
      });
      expect(searchClient.emit).toHaveBeenCalledWith(
        'catalog.product.changed',
        expect.objectContaining({ productId: '10', active: true }),
      );
    });

    it('OPT-1: to‘xtatilgan yoki shartnomasiz optovik mahsuloti tasdiqlanmaydi — 409', async () => {
      productRepo.findOne.mockResolvedValue(pending());
      shopRepo.findOne.mockResolvedValue({
        id: '9',
        status: ShopStatus.SUSPENDED,
        isDeleted: false,
        ...CONTRACT,
      });
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        ConflictException,
      );
      shopRepo.findOne.mockResolvedValue({
        id: '9',
        status: ShopStatus.ACTIVE,
        isDeleted: false,
        contractNumber: null,
        contractDate: null,
      });
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('og‘irliksiz eski mahsulotni tasdiqlab bo‘lmaydi — 400', async () => {
      productRepo.findOne.mockResolvedValue(pending({ weightGrams: null }));
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('BE-41: CPA mahsuloti MXIK yoki qadoq kodisiz tasdiqlanmaydi — 400; CPA emas — kodsiz ham tasdiqlanadi', async () => {
      productRepo.findOne.mockResolvedValue(pending({ mxikCode: null }));
      await expect(service.adminApprove('10')).rejects.toThrow(
        'CPA mahsuloti uchun MXIK va qadoq kodini kiriting (fiskal chek)',
      );
      productRepo.findOne.mockResolvedValue(pending({ packageCode: null }));
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      productRepo.findOne.mockResolvedValue(
        pending({ cpaEnabled: false, mxikCode: null, packageCode: null }),
      );
      await expect(service.adminApprove('10')).resolves.toMatchObject({
        status: ProductStatus.ACTIVE,
      });
    });

    it('BE-41: STIRsiz optovikning CPA mahsuloti tasdiqlanmaydi — 409 (chekda komitent bo‘lmaydi)', async () => {
      productRepo.findOne.mockResolvedValue(pending());
      shopRepo.findOne.mockResolvedValue({
        id: '9',
        status: ShopStatus.ACTIVE,
        isDeleted: false,
        tin: null,
        ...CONTRACT,
      });
      await expect(service.adminApprove('10')).rejects.toThrow(
        'Optovik STIR i kiritilmagan — CPA mahsulotini tasdiqlab bo‘lmaydi (fiskal chek)',
      );
    });

    it('BE-41: STIRsiz optovikda CPA emas mahsulot tasdiqlanadi, lekin keyin CPA ni yoqib bo‘lmaydi — 409', async () => {
      shopRepo.findOne.mockResolvedValue({
        id: '9',
        status: ShopStatus.ACTIVE,
        isDeleted: false,
        tin: null,
        ...CONTRACT,
      });
      productRepo.findOne.mockResolvedValue(pending({ cpaEnabled: false }));
      await expect(service.adminApprove('10')).resolves.toMatchObject({
        status: ProductStatus.ACTIVE,
      });
      productRepo.findOne.mockResolvedValue(
        pending({ status: ProductStatus.ACTIVE, cpaEnabled: false }),
      );
      await expect(
        service.adminUpdate('10', { cpaEnabled: true }),
      ).rejects.toThrow('Optovik STIR i kiritilmagan — CPA ni yoqib bo‘lmaydi');
    });

    it('BE-41: sotuvdagi CPA mahsulotidan kodni olib tashlab bo‘lmaydi; kodsiz eskisida CPA ni o‘chirish va kod kiritish mumkin', async () => {
      const active = () => pending({ status: ProductStatus.ACTIVE });
      productRepo.findOne.mockResolvedValue(active());
      await expect(
        service.adminUpdate('10', { mxikCode: null }),
      ).rejects.toBeInstanceOf(BadRequestException);

      const legacy = () =>
        pending({
          status: ProductStatus.ACTIVE,
          mxikCode: null,
          packageCode: null,
        });
      productRepo.findOne.mockResolvedValue(legacy());
      // boshqa maydonni tahrirlashdan oldin kod kiritilishi kerak
      await expect(
        service.adminUpdate('10', { affiliateFee: 60000 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      productRepo.findOne.mockResolvedValue(legacy());
      await expect(
        service.adminUpdate('10', { cpaEnabled: false }),
      ).resolves.toMatchObject({ cpaEnabled: false });
      productRepo.findOne.mockResolvedValue(legacy());
      await expect(
        service.adminUpdate('10', {
          mxikCode: '08517001001000000',
          packageCode: '1500012',
        }),
      ).resolves.toMatchObject({
        mxikCode: '08517001001000000',
        packageCode: '1500012',
      });
    });

    it('tasdiqlangan mahsulotni qayta tasdiqlash — 409', async () => {
      productRepo.findOne.mockResolvedValue(
        pending({ status: ProductStatus.ACTIVE }),
      );
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('TC6: CPA mahsulotida ikki faol variant bo‘lsa tasdiqlanmaydi — 400', async () => {
      (variantRepo as any).count = jest.fn(async () => 2);
      productRepo.findOne.mockResolvedValue(pending());
      await expect(service.adminApprove('10')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rad — REJECTED, sabab saqlanadi, qidiruvdan chiqadi', async () => {
      productRepo.findOne.mockResolvedValue(pending());
      const saved = await service.adminReject('10', '  Rasm sifatsiz  ', '3');
      expect(saved).toMatchObject({
        status: ProductStatus.REJECTED,
        moderationNote: 'Rasm sifatsiz',
        statusChangedById: '3',
        statusChangedAt: expect.any(Date),
      });
      // updated_at ham o‘sha vaqt — admin kartasi «holatdan keyin tahrirlangan» deb o‘ylamaydi
      expect(saved.updatedAt).toEqual(saved.statusChangedAt);
      expect(searchClient.emit).toHaveBeenCalledWith(
        'catalog.product.changed',
        expect.objectContaining({ productId: '10', active: false }),
      );
    });

    it('TC7: admin BAD belgisini va CPA ni o‘zgartiradi; holat tahrirda o‘zgarmaydi', async () => {
      productRepo.findOne
        .mockResolvedValueOnce(pending())
        .mockResolvedValue(null);
      const saved = await service.adminUpdate('10', {
        isBad: true,
        cpaEnabled: false,
        affiliateFee: 65000,
      });
      expect(saved).toMatchObject({
        isBad: true,
        cpaEnabled: false,
        affiliateFee: 65000,
        status: ProductStatus.PENDING_REVIEW,
      });
      // BE-25: oddiy tahrir holat tarixini yozmaydi
      expect(saved).not.toHaveProperty('statusChangedAt');
      expect(saved).not.toHaveProperty('statusChangedById');
    });

    describe('BE-90 (OPR-10): faollashtirishda o‘zbek va rus skripti', () => {
      let scripts: { callScript: string | null; callScriptRu: string | null };
      let lead: { send: jest.Mock };
      const withGate = (flag: string | undefined) =>
        new ProductService(
          productRepo as any,
          shopRepo as any,
          categoryRepo as any,
          variantRepo as any,
          searchClient as any,
          notificationClient as any,
          rules as any,
          new OfferScriptsGate(
            new ConfigService(
              flag === undefined ? {} : { OFFER_SCRIPTS_REQUIRED: flag },
            ),
            lead as any,
          ),
        );
      beforeEach(() => {
        scripts = { callScript: 'Assalomu alaykum…', callScriptRu: null };
        lead = {
          send: jest.fn(() =>
            of({
              productId: '10',
              highlights: [],
              boxContents: [],
              ...scripts,
            }),
          ),
        };
      });

      it('bayroq yoqilganda ru bo‘sh CPA offerni tasdiqlash — 400, saqlanmaydi va qidiruvga chiqmaydi', async () => {
        productRepo.findOne.mockResolvedValue(pending());
        await expect(withGate('on').adminApprove('10', '3')).rejects.toThrow(
          /OPR-10.*rus skripti kiritilmagan/,
        );
        await expect(
          withGate('on').adminApprove('10', '3'),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(lead.send).toHaveBeenCalledWith(
          { cmd: 'lead.offer-content.get' },
          { productId: '10' },
        );
        expect(productRepo.save).not.toHaveBeenCalled();
        expect(searchClient.emit).not.toHaveBeenCalled();
      });

      it('bayroq yoqilganda sotuvdagi mahsulotda CPA ni ru siz yoqish — 400; ikkala skript bilan — yoqiladi', async () => {
        const active = () =>
          pending({ status: ProductStatus.ACTIVE, cpaEnabled: false });
        productRepo.findOne.mockResolvedValue(active());
        await expect(
          withGate('on').adminUpdate('10', { cpaEnabled: true }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(productRepo.save).not.toHaveBeenCalled();

        scripts.callScriptRu = 'Здравствуйте…';
        productRepo.findOne.mockResolvedValue(active());
        await expect(
          withGate('on').adminUpdate('10', { cpaEnabled: true }),
        ).resolves.toMatchObject({ cpaEnabled: true });
      });

      it('bayroq yoqilganda ikkala skript bilan tasdiqlanadi; CPA siz mahsulot va boshqa tahrir — skript so‘ralmaydi', async () => {
        scripts.callScriptRu = 'Здравствуйте…';
        productRepo.findOne.mockResolvedValue(pending());
        await expect(withGate('on').adminApprove('10')).resolves.toMatchObject({
          status: ProductStatus.ACTIVE,
        });
        expect(lead.send).toHaveBeenCalledTimes(1);

        scripts.callScriptRu = null;
        lead.send.mockClear();
        productRepo.findOne.mockResolvedValue(pending({ cpaEnabled: false }));
        await expect(withGate('on').adminApprove('10')).resolves.toMatchObject({
          status: ProductStatus.ACTIVE,
        });
        productRepo.findOne.mockResolvedValue(
          pending({ status: ProductStatus.ACTIVE }),
        );
        await expect(
          withGate('on').adminUpdate('10', { affiliateFee: 60000 }),
        ).resolves.toMatchObject({ affiliateFee: 60000 });
        expect(lead.send).not.toHaveBeenCalled();
      });

      it('bayroq o‘chiq (sukut) — ru siz ham tasdiqlanadi, lead-service ga so‘rov ketmaydi', async () => {
        for (const flag of [undefined, 'off']) {
          productRepo.findOne.mockResolvedValue(pending());
          await expect(
            withGate(flag).adminApprove('10'),
          ).resolves.toMatchObject({ status: ProductStatus.ACTIVE });
        }
        expect(lead.send).not.toHaveBeenCalled();
      });
    });

    it('BE-25: 409 bo‘lgan amal holat tarixini yozmaydi; noto‘g‘ri ID — 404 (bazaga bormaydi)', async () => {
      productRepo.findOne.mockResolvedValue(
        pending({ status: ProductStatus.ACTIVE }),
      );
      await expect(service.adminApprove('10', '3')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(productRepo.save).not.toHaveBeenCalled();
      productRepo.findOne.mockClear();
      await expect(service.adminApprove('abc')).rejects.toMatchObject({
        status: 404,
      });
      expect(productRepo.findOne).not.toHaveBeenCalled();
    });
  });

  it('boshqa seller mahsulotini tahrirlashni 403 bilan bloklaydi', async () => {
    productRepo.findOne.mockResolvedValue({
      id: '10',
      ownerUserId: '99',
      isDeleted: false,
    });

    await expect(
      service.update('42', '10', { name: 'Begona mahsulot' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(productRepo.save).not.toHaveBeenCalled();
  });

  it('o‘z mahsulotini soft-delete qiladi', async () => {
    const product = {
      id: '10',
      ownerUserId: '42',
      isDeleted: false,
    };
    productRepo.findOne.mockResolvedValue(product);

    await expect(service.remove('42', '10')).resolves.toEqual({
      id: '10',
      deleted: true,
    });
    expect(productRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ isDeleted: true }),
    );
  });

  it('C4.5: admin suspend mahsulotni bloklaydi va searchdan yashiradi', async () => {
    const product = {
      id: '10',
      shopId: '5',
      ownerUserId: '42',
      name: 'Telefon',
      status: ProductStatus.ACTIVE,
      isBlocked: false,
      isDeleted: false,
    };
    productRepo.findOne.mockResolvedValue(product);

    await expect(service.adminSuspend('10', '3')).resolves.toMatchObject({
      isBlocked: true,
      // BE-25: to‘xtatish ham holat o‘zgarishi — kim va qachon
      statusChangedById: '3',
      statusChangedAt: expect.any(Date),
    });
    expect(searchClient.emit).toHaveBeenCalledWith(
      'catalog.product.changed',
      expect.objectContaining({ productId: '10', active: false }),
    );
  });

  it('C6.6 TC1/TC2/TC4: admin hide storefront/searchdan yashiradi va sellerga sabab yuboradi', async () => {
    const product = {
      id: '10',
      shopId: '5',
      ownerUserId: '42',
      name: 'Telefon',
      status: ProductStatus.ACTIVE,
      isBlocked: false,
      isDeleted: false,
    };
    productRepo.findOne.mockResolvedValue(product);

    await expect(
      service.adminHide('10', 'Rasm qoidalarga zid', '3'),
    ).resolves.toMatchObject({
      isBlocked: true,
      statusChangedById: '3',
      statusChangedAt: expect.any(Date),
    });
    expect(searchClient.emit).toHaveBeenCalledWith(
      'catalog.product.changed',
      expect.objectContaining({ productId: '10', active: false }),
    );
    expect(notificationClient.emit).toHaveBeenCalledWith('product.hidden', {
      sellerUserId: '42',
      productId: '10',
      productName: 'Telefon',
      shopId: '5',
      reason: 'Rasm qoidalarga zid',
    });
  });

  it('C4.5: admin reactivate mahsulotni qayta indekslaydi', async () => {
    const product = {
      id: '10',
      shopId: '5',
      name: 'Telefon',
      status: ProductStatus.ACTIVE,
      isBlocked: true,
      isDeleted: false,
    };
    productRepo.findOne.mockResolvedValue(product);
    shopRepo.findOne.mockResolvedValue({
      id: '5',
      name: 'Market',
      status: ShopStatus.ACTIVE,
      isDeleted: false,
    });

    // tizim (admin ID siz) — kim null, vaqt yoziladi
    await expect(service.adminReactivate('10')).resolves.toMatchObject({
      isBlocked: false,
      statusChangedById: null,
      statusChangedAt: expect.any(Date),
    });
    expect(searchClient.emit).toHaveBeenCalledWith(
      'catalog.product.changed',
      expect.objectContaining({ productId: '10', active: true }),
    );
  });

  it('BE-25 (FE-25): arxivdagi mahsulot rad etilmaydi va «qayta yoqish» bilan qaytmaydi — 409', async () => {
    productRepo.findOne.mockResolvedValue({
      id: '10',
      status: ProductStatus.ARCHIVED,
      isBlocked: true,
      isDeleted: false,
    });
    await expect(service.adminReject('10', 'Sabab')).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.adminReactivate('10')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(productRepo.save).not.toHaveBeenCalled();
    expect(searchClient.emit).not.toHaveBeenCalled();
  });

  it('C4.5: noto‘g‘ri product moderatsiya holati 409', async () => {
    productRepo.findOne.mockResolvedValue({
      id: '10',
      isBlocked: true,
      isDeleted: false,
    });
    await expect(service.adminSuspend('10')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('productga rasm qo‘shadi va cover sifatida belgilaydi', async () => {
    productRepo.findOne.mockResolvedValue({
      id: '10',
      ownerUserId: '42',
      images: ['http://minio/old.jpg'],
      imageUrl: null,
      isDeleted: false,
    });

    await service.addImage('42', '10', 'http://minio/new.jpg', true);

    expect(productRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        images: ['http://minio/old.jpg', 'http://minio/new.jpg'],
        imageUrl: 'http://minio/new.jpg',
      }),
    );
  });

  it('/products/my owner, filter, search va paginationni qo‘llaydi', async () => {
    const qb: Record<string, jest.Mock> = {};
    for (const method of [
      'where',
      'andWhere',
      'setParameter',
      'orderBy',
      'skip',
      'take',
    ]) {
      qb[method] = jest.fn().mockReturnValue(qb);
    }
    qb.getManyAndCount = jest
      .fn()
      .mockResolvedValue([[{ id: '10', ownerUserId: '42' }], 21]);
    productRepo.createQueryBuilder.mockReturnValue(qb);

    await expect(
      service.getMine('42', {
        search: 'phone',
        status: ProductStatus.ACTIVE,
        categoryId: '3',
        page: 2,
        limit: 10,
      }),
    ).resolves.toMatchObject({
      total: 21,
      page: 2,
      limit: 10,
      totalPages: 3,
    });
    expect(qb.where).toHaveBeenCalledWith(
      'product.owner_user_id = :ownerUserId',
      { ownerUserId: '42' },
    );
    expect(qb.skip).toHaveBeenCalledWith(10);
    expect(qb.take).toHaveBeenCalledWith(10);
  });
});
