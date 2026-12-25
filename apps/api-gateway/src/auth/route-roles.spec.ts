import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { ExecutionContext, HttpException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { of, throwError } from 'rxjs';
import {
  AccountGate,
  IS_PUBLIC_KEY,
  JwtAuthGuard,
  LegacyRole,
  Role,
  ROLES_KEY,
  RolesGuard,
} from '@app/common';
import { CurrentRoleGuard } from './current-role.guard';

/**
 * BE-05: gateway'ning har bir yo‘li global guard zanjiridan (JwtAuthGuard → CurrentRoleGuard → RolesGuard, app.module
 * dagi tartibda) tokensiz, sakkiz rolning har biri va bloklangan foydalanuvchi bilan o‘tkaziladi. Kutilgan ruxsatlar —
 * TZ 3-bo‘lim jadvali; yangi yo‘l qo‘shilsa yoki rol o‘zgarsa, shu ro‘yxat ham o‘zgarishi kerak.
 */

interface RouteInfo {
  key: string; // 'GET /admin/leads'
  cls: object;
  handler: object;
  isPublic: boolean;
  roles: Array<Role | LegacyRole> | undefined;
}

const controllerFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return path.endsWith('.controller.ts') ? [path] : [];
  });

const join_ = (...parts: string[]) =>
  '/' +
  parts
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .join('/');

function collectRoutes(): RouteInfo[] {
  const reflector = new Reflector();
  const routes: RouteInfo[] = [];
  for (const file of controllerFiles(join(__dirname, '..'))) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = require(file) as Record<string, unknown>;
    for (const cls of Object.values(exported)) {
      if (typeof cls !== 'function') continue;
      const base: unknown = Reflect.getMetadata(PATH_METADATA, cls);
      if (base === undefined) continue;
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = cls.prototype[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method: RequestMethod | undefined = Reflect.getMetadata(
          METHOD_METADATA,
          handler,
        );
        if (method === undefined) continue;
        const paths: string[] = [].concat(
          Reflect.getMetadata(PATH_METADATA, handler) ?? '',
        );
        const bases: string[] = [].concat(base as never);
        const isPublic = !!reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          handler,
          cls,
        ]);
        const roles = reflector.getAllAndOverride<
          Array<Role | LegacyRole> | undefined
        >(ROLES_KEY, [handler, cls]);
        for (const b of bases)
          for (const p of paths)
            routes.push({
              key: `${RequestMethod[method]} ${join_(b, p)}`,
              cls,
              handler,
              isPublic,
              roles,
            });
      }
    }
  }
  return routes.sort((a, b) => a.key.localeCompare(b.key));
}

const routes = collectRoutes();
const routeKeys = routes.map((route) => route.key);

/** Tizimga kirgan har kimga ochiq: o‘z profili, sessiyalari, bildirishnomalari va murojaatlari. */
const ANY_SIGNED_IN = [
  'DELETE /auth/sessions/:id',
  'GET /auth/me',
  'GET /auth/sessions',
  'GET /notifications',
  'GET /support/tickets',
  'GET /support/tickets/:id',
  'GET /whoami',
  'PATCH /auth/profile',
  'PATCH /notifications/:id/read',
  'PATCH /notifications/read-all',
  'POST /auth/logout',
  // BE-140: parolni hozirgi parol bilan almashtirish; SMS bilan kiradigan rollarga SMS yoqiq rejimda identity 409
  'POST /auth/password/change',
  // BE-15 (TEL-7): guard’siz — har rolning urinishi auditga tushsin; ruxsatni lead-service hal qiladi (`recordingAccess`)
  'POST /calls/:id/recording-link',
  'POST /support/tickets',
  'POST /support/tickets/:id/messages',
];

/** BE-84 (SOT-10): Telegram botni ulash — sotuvchi va optovik. */
const TELEGRAM_ROUTES = [
  'DELETE /notifications/telegram',
  'GET /notifications/telegram',
  'PATCH /notifications/telegram/topics/:topic',
  'POST /notifications/telegram/link',
];

/** BE-80: tasdiqlanmagan YaTT operatorga ochiq yagona bo‘lim. */
const OPERATOR_APPLICATION_ROUTES = [
  'GET /operator/application',
  'POST /operator/application',
  'POST /operator/application/agreements',
  'POST /operator/application/document/link',
];

/** TZ 3-bo‘lim jadvali bo‘yicha har rolga ochiq yo‘llar (ANY_SIGNED_IN dan tashqari). */
const EXPECTED: Partial<Record<Role, string[]>> = {
  // Offerlar, oqim va postback, o‘z lidlari statistikasi, pul yechish — faqat sotuvchi.
  [Role.AFFILIATE]: [
    ...routeKeys.filter((key) => /^[A-Z]+ \/affiliate\//.test(key)),
    ...TELEGRAM_ROUTES,
  ],
  // BE-46: o‘z akt-sverkalari — qabul va e’tiroz (FE-24). BE-30: kabinet — profil, panel, mahsulot taklifi va narx
  // hisobi, postavka arizasi, yopiq hujjatlar (OPT-1–4). BE-61: buyurtmalar (tovar taqdiri) va qaytganlar (OPT-3).
  // BE-99: sotuv tahlili (OPT-5). BE-100: bazaviy narxni o‘zgartirish so‘rovi (OPT-6; tasdiq va rad — faqat ADMIN,
  // SUPERADMIN, snapshotda). Hammasi `/wholesaler/` ostida, boshqa hech narsa.
  [Role.WHOLESALER]: [
    ...routeKeys.filter((key) => /^[A-Z]+ \/wholesaler\//.test(key)),
    ...TELEGRAM_ROUTES,
  ],
  // Lidni bron qilish va natija kiritish; buyurtmani topshirilgunga qadar bekor qilish (BE-18, BUY-3).
  // BE-25 (FE-08): joriy holat, mahsulot paneli, bugungi urinishlar, navbat hajmi (boshqa operatorlarsiz).
  [Role.OPERATOR_LEAD]: [
    // BE-15 (OPR-6, TEL-7): qo‘ng‘iroq va o‘z yozuvini tinglash
    'GET /operator/calls',
    'GET /operator/calls/:id',
    'POST /operator/calls/:id/hangup',
    'POST /operator/leads/:id/call',
    // BE-89 (TEL-12): faqat o‘z qo‘ng‘iroq baholari (boshqa operatorniki — 403, lead-service tekshiradi)
    'GET /call-reviews/:id',
    'GET /operator/call-reviews',
    'GET /operator/attempts',
    'GET /operator/leads',
    'GET /operator/leads/:id',
    'GET /operator/leads/:id/product',
    'GET /operator/queue-summary',
    'GET /operator/state',
    'GET /operator/stats',
    'PATCH /operator/leads/:id/address',
    'POST /operator/leads/:id/quote',
    'POST /operator/leads/:id/result',
    'POST /operator/leads/next',
    // BE-45 (OPR-4): qo‘shimcha tovar (upsell)
    'GET /operator/leads/:id/upsell',
    'POST /operator/leads/:id/items',
    'DELETE /operator/leads/:id/items/:itemId',
    'POST /operator/leads/:id/upsell/decline',
    // BE-25 (FE-26): operator o‘zi tasdiqlagan buyurtmalar
    'GET /operator/orders',
    'GET /operator/orders/:id',
    'POST /operator/orders/:id/cancel',
    // BE-96: o‘zi tasdiqlagan buyurtmaga «Manzil noto‘g‘ri» belgisi (nazoratchi ro‘yxatiga)
    'POST /operator/orders/:id/address-problem',
    'PUT /operator/state',
    // BE-44: mijoz qo‘ng‘iroq qilsa — qaytarish so‘rovini kiritadi
    'POST /admin/orders/:id/returns',
    // BE-67: mijoz shikoyatini yozadi (lid kartasidan yoki buyurtma bo‘yicha); ro‘yxat va yopish — faqat admin
    'POST /admin/complaints',
    // BE-88 (OPR-9): faqat o‘z smenalari va hisoboti (ID tokendan; boshqa operator — 403, TC3)
    'GET /operator/shifts',
    'GET /operator/shifts/report',
    // BE-80: YaTT operator arizasi (shtatdagi operator — identity 403); qaror — ADMIN, SUPERADMIN (snapshotda)
    ...OPERATOR_APPLICATION_ROUTES,
    // BE-81: YaTT operator hisobi va pul yechish (shtatdagi operator — 403 kontrollerda)
    'GET /operator/balance',
    'GET /operator/balance/movements',
    'GET /operator/withdrawals',
    'POST /operator/withdrawals',
    'GET /operator/withdrawals/:id/receipt',
  ],
  // Operator ishi + navbat xulosasi, o‘tkazish va qizil ro‘yxat, lidlar ro‘yxati (qayta ochish — faqat admin).
  // BE-18: buyurtmalar ro‘yxati va kartasi (TC12, FE-26), bekor qilish (BUY-3).
  // BE-21: kunlik COD sverkasi (TZ «Sverka farqi» → nazoratchi va moliya).
  [Role.SUPERVISOR]: [
    // BE-15 (TZ 3: «Qo‘ng‘iroq yozuvini tinglash» — nazoratchi hammasini; yuklab olish yo‘q)
    'GET /calls',
    'GET /calls/report', // BE-93 (TEL-15)
    'GET /operator/calls',
    'GET /operator/calls/:id',
    'POST /operator/calls/:id/hangup',
    'POST /operator/leads/:id/call',
    // BE-89 (TEL-12): yozuvni varaqa bo‘yicha baholash, baholar, varaqa va haftalik kvota; o‘z baholari
    'POST /calls/:id/review',
    'GET /call-reviews',
    'GET /call-reviews/:id',
    'GET /call-reviews/quota',
    'GET /call-reviews/template',
    'GET /operator/call-reviews',
    'GET /admin/finance/cod-reconciliation',
    'GET /admin/leads',
    'GET /admin/leads/filter-options',
    'GET /admin/leads/:id',
    'GET /admin/orders',
    'GET /admin/orders/:id',
    'POST /admin/orders/:id/cancel',
    'POST /admin/orders/:id/returns',
    'POST /operator/orders/:id/cancel',
    'GET /operator/attempts',
    'GET /operator/leads',
    'GET /operator/leads/:id',
    'GET /operator/leads/:id/product',
    'GET /operator/queue-summary',
    'GET /operator/state',
    'GET /operator/stats',
    'GET /supervisor/red-list',
    'GET /supervisor/transfers',
    // BE-55 (AC3): o‘z jamoasi va faqat o‘z operatorlari ko‘rsatkichlari (admin emas — faqat nazoratchi)
    'GET /supervisor/metrics',
    'GET /supervisor/team',
    // BE-96 (BUY-7): muammoli buyurtmalar — ro‘yxat, tarix, «Hal qilindi» (admin va superadmin ham — snapshotda);
    // «Manzil noto‘g‘ri» belgisi
    'GET /supervisor/problem-orders',
    'GET /supervisor/problem-orders/:orderId/history',
    'POST /supervisor/problem-orders/:orderId/resolve',
    'POST /operator/orders/:id/address-problem',
    'PATCH /operator/leads/:id/address',
    'POST /operator/leads/:id/quote',
    'POST /operator/leads/:id/result',
    'POST /operator/leads/next',
    // BE-45 (OPR-4): qo‘shimcha tovar (upsell)
    'GET /operator/leads/:id/upsell',
    'POST /operator/leads/:id/items',
    'DELETE /operator/leads/:id/items/:itemId',
    'POST /operator/leads/:id/upsell/decline',
    'POST /supervisor/leads/:id/transfer',
    'PUT /operator/state',
    // BE-88 (OPR-9): smena jadvali (CRUD) va ish vaqti hisoboti — faqat o‘z jamoasi (admin, superadmin — hammasi)
    'GET /supervisor/shifts',
    'POST /supervisor/shifts',
    'PATCH /supervisor/shifts/:id',
    'DELETE /supervisor/shifts/:id',
    'GET /supervisor/shifts/report',
    'GET /supervisor/shifts/report/csv',
    // BE-67: nazoratchi shikoyat yozadi (manba — SUPERVISOR); ro‘yxat va yopish — faqat admin
    'POST /admin/complaints',
  ],
  // Qoldiqni ko‘rish; HQ kirim va tuzatish — BE-16 (to‘liq qabul akti BE-17); yig‘ish, qadoq, yorliq, topshirish — BE-19.
  // BE-17: postavka qabuli, partiyalar, qaytganlarni saralash (qabul va saralash — faqat omborchi va superadmin).
  [Role.WAREHOUSE]: [
    // BE-25 (OMB-1): arizasiz postavkada optovik va mahsulot tanlanadi — faqat ro‘yxat, narx va rekvizitlarsiz
    // (`warehouse-view.ts`, `warehouse-view.spec.ts`)
    'GET /admin/wholesalers',
    'GET /admin/products',
    'GET /admin/inventory/lots',
    // BE-25 (FE-23 §9): optovik kabinetidan partiyani qaytarib olish so‘rovlari
    'GET /admin/inventory/lot-return-requests',
    // BE-98 (OMB-8): 90 kun sotilmagan partiyalar — ko‘radi; haftalik xabarni ishga tushirish — admin, superadmin
    'GET /admin/inventory/stale-lots',
    // BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tirozlarni ko‘radi va fayllarini ochadi; javob — faqat admin, superadmin
    'GET /admin/inventory/shipment-disputes',
    'POST /admin/inventory/shipments/:id/dispute/files/:fileId/link',
    'GET /admin/inventory/shipments',
    'GET /admin/inventory/shipments/:id',
    'GET /admin/inventory/shipments/:id/act.pdf',
    'POST /admin/inventory/shipments',
    'POST /admin/inventory/shipments/:id/in-transit',
    'POST /admin/inventory/shipments/:id/receive',
    'GET /warehouse/returns',
    'GET /warehouse/returns/:orderId/defect-act.pdf',
    'POST /warehouse/returns/:orderId/grade',
    // BE-25 (FE-18 §3–§4): saralanganlar, brak aktlari va rasmlari, Elchi’dan qabul akti, ro‘yxatda yo‘q posilka xabari
    'GET /warehouse/returns/graded',
    'POST /warehouse/returns/:orderId/photos',
    'POST /warehouse/returns/alerts',
    'GET /warehouse/defect-acts',
    'GET /warehouse/return-receipts',
    'POST /warehouse/return-receipts',
    'POST /warehouse/return-receipts/:id/scans',
    'POST /warehouse/return-receipts/:id/finish',
    'POST /warehouse/return-receipts/:id/cancel',
    'GET /warehouse/return-receipts/:id/pdf',
    // BE-57 (OMB-6): brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish (kun belgilash va rad
    // etish — faqat admin, superadmin)
    'GET /warehouse/wholesaler-returns',
    'POST /warehouse/wholesaler-returns/acts',
    'POST /warehouse/wholesaler-returns/acts/:id/handover',
    'POST /warehouse/wholesaler-returns/acts/:id/cancel',
    'GET /warehouse/wholesaler-returns/acts/:id/pdf',
    'POST /warehouse/wholesaler-returns/acts/:id/signed',
    'GET /admin/inventory/movements',
    'GET /admin/inventory/stock',
    'POST /admin/inventory/adjust',
    'POST /admin/inventory/inbound',
    // BE-97 (OMB-7): inventarizatsiya — vazifani ochish va sanaganni kiritish (yopish — admin)
    'GET /admin/inventory/counts',
    'GET /admin/inventory/counts/:id',
    'POST /admin/inventory/counts',
    'POST /admin/inventory/counts/:id/lines',
    'GET /warehouse/handover-acts',
    'GET /warehouse/handover-acts/:id',
    'GET /warehouse/handover-acts/:id/pdf',
    'GET /warehouse/orders/:id/label',
    'GET /warehouse/pick-list',
    'POST /warehouse/handover-acts',
    'POST /warehouse/tasks/:id/pack',
    'POST /warehouse/tasks/:id/scan',
    // BE-59 (OMB-2): SKU/yacheyka skani, ko‘chirish, SKU yorlig‘i, yacheyka ma’lumotnomasi; yorliq o‘lchamini
    // o‘zgartirish — faqat admin, superadmin
    'GET /warehouse/sku/:code',
    'POST /warehouse/sku/:variantId/move',
    'GET /warehouse/sku/:variantId/label',
    'GET /warehouse/cells',
    'POST /warehouse/cells',
    'PATCH /warehouse/cells/:id',
    'GET /warehouse/settings/sku-label',
  ],
  // To‘lovni tasdiqlash va Elchi sverkasi.
  [Role.FINANCE]: [
    'GET /admin/finance/act-responses/acts/:id',
    'GET /admin/finance/act-responses/disputes',
    'GET /admin/finance/cod-reconciliation',
    'POST /admin/finance/cod-reconciliation/run',
    'GET /admin/finance/settlements/settings',
    // BE-63: 1% soliq reestri va eksporti (CSV/XLSX) — faqat FINANCE va SUPERADMIN
    'GET /admin/finance/tax/withholding',
    'GET /admin/finance/tax/withholding/export',
    // BE-104: aylanma solig‘i hisoboti va XLSX — faqat FINANCE va SUPERADMIN
    'GET /admin/finance/tax/turnover',
    'GET /admin/finance/tax/turnover/export',
    'GET /admin/finance/reconciliation/days',
    // FE-19 §6: kun eksporti (CSV/PDF) [taklif: TZ «eksport faqat admin»]
    'GET /admin/finance/reconciliation/days/:day/export',
    'GET /admin/finance/reconciliation/items',
    // FE-19 §3–4: kutilayotgan kunlar va kechikkanlar jami
    'GET /admin/finance/reconciliation/awaiting',
    'GET /admin/finance/reconciliation/awaiting/items',
    'GET /admin/finance/reconciliation/late',
    // BE-46 TC3: Elchi bilan avtomatik tekshiruv (ega 2026-11-24 «Avtomatik so‘rov»)
    'GET /admin/finance/reconciliation/elchi-check',
    'GET /admin/finance/reconciliation/elchi-check/items',
    'POST /admin/finance/reconciliation/elchi-check/items/:id/resolve',
    'POST /admin/finance/reconciliation/elchi-check/run',
    'GET /admin/finance/settlements',
    'GET /admin/finance/settlements/:id',
    'GET /admin/finance/settlements/:id/act.pdf',
    'GET /admin/finance/settlements/bank-file',
    // BE-27: moliya sozlamalarini ko‘radi (o‘zgartirish — faqat SUPERADMIN)
    'GET /admin/finance/settings',
    'GET /admin/finance/withdrawals',
    // BE-120: optovikka erta to‘lov
    'GET /admin/finance/early-payments',
    'GET /admin/finance/early-payments/:id',
    'GET /admin/finance/early-payments/:id/bank-file',
    'POST /admin/finance/early-payments/:id/approve',
    'POST /admin/finance/early-payments/:id/reject',
    'POST /admin/finance/early-payments/:id/paid',
    'POST /admin/finance/act-responses/disputes/:id/answer',
    'POST /admin/finance/reconciliation/items/:id/resolve',
    'POST /admin/finance/settlements/:id/paid',
    'POST /admin/finance/settlements/run',
    'POST /admin/finance/withdrawals/:id/approve',
    'POST /admin/finance/withdrawals/:id/paid',
    'POST /admin/finance/withdrawals/:id/payout-result',
    'POST /admin/finance/withdrawals/:id/reject',
    'POST /admin/finance/operators/:id/withdrawals', // BE-81
    'PUT /admin/finance/affiliates/:id/self-employed',
    // FE-19 §7: sverkada Elchi tarifi bilan solishtirish — faqat o‘qish (yangi tarif — SUPERADMIN)
    'GET /admin/pricing/elchi-tariffs',
    // BE-25 (FE-14 §2): narx sozlamasi ta’siri — faqat hisob, hech narsa saqlanmaydi
    'POST /admin/pricing/policy/preview',
    // BE-25 5-tur: JShShIR arizalari — ko‘rish ADMIN ham; raqam, hujjat va qaror — moliya
    'GET /admin/finance/self-employed',
    'GET /admin/finance/self-employed/:id',
    'GET /admin/finance/self-employed/:id/document',
    'POST /admin/finance/self-employed/:id/approve',
    'POST /admin/finance/self-employed/:id/reject',
    'POST /admin/finance/self-employed/:id/reveal',
    'POST /admin/finance/self-employed/:id/revoke',
    // BE-62: moliya hisoblari va Elchi hisobi — faqat FINANCE va SUPERADMIN (ADMIN ataylab yo‘q, TC5)
    'GET /admin/finance/accounts',
    'GET /admin/finance/accounts/:type/:ownerId/entries',
    'GET /admin/finance/elchi-account',
    'GET /admin/finance/elchi-account/parcels',
    'GET /admin/finance/elchi-account/tariff-gaps',
    // BE-125: yuridik va soliq hujjatlari — faqat FINANCE va SUPERADMIN
    'GET /admin/finance/legal/commission-report',
    'GET /admin/finance/legal/commission-report/pdf',
    'GET /admin/finance/legal/elchi-act',
    'GET /admin/finance/legal/elchi-act/pdf',
    'GET /admin/finance/legal/esf-export',
    // BE-51: oylik operator bonuslari hisoboti (ish haqi uchun) — faqat FINANCE va SUPERADMIN (TC6: operator — 403)
    'GET /admin/finance/operator-bonuses',
    'GET /admin/finance/operator-bonuses/csv',
    // BE-124: bonus vedomosti PDF va moliya kvitansiyasi — faqat FINANCE va SUPERADMIN
    'GET /admin/finance/operator-bonuses/pdf',
    'GET /admin/finance/withdrawals/:id/receipt',
  ],
};

const jwt = new JwtService({ secret: 'be05-route-roles-test' });
const reflector = new Reflector();
const BLOCKED = 'blocked-user';
/** BE-140: hisobda qadam qolgan foydalanuvchilar — identity javobida `gate`. */
const GATED: Record<string, AccountGate> = {
  'vaqtinchalik-parol': AccountGate.PASSWORD_CHANGE_REQUIRED,
  'ofertasiz-sotuvchi': AccountGate.OFFER_NOT_ACCEPTED,
  'tasdiqsiz-operator': AccountGate.OPERATOR_NOT_APPROVED,
};
// identity: bloklangan (authVersion oshgan) foydalanuvchi tokeni — 401 (C6.5, `identity.user.authorize-token`).
const identity = {
  send: jest.fn((_pattern: unknown, data: { userId: string }) =>
    data.userId === BLOCKED
      ? throwError(() => ({ status: 401, message: 'Token bekor qilingan' }))
      : of({
          authorized: true,
          ...(GATED[data.userId] ? { gate: GATED[data.userId] } : {}),
        }),
  ),
};
const guards = [
  new JwtAuthGuard(jwt, reflector),
  new CurrentRoleGuard(reflector, identity as never),
  new RolesGuard(reflector),
];

/** Guard zanjiri natijasi: 200 (o‘tdi), 401 yoki 403. */
async function statusOf(
  route: RouteInfo,
  token?: { sub: string; role: Role },
): Promise<number> {
  const request = {
    method: route.key.split(' ')[0],
    headers: token
      ? { authorization: `Bearer ${jwt.sign({ ...token, authVersion: 1 })}` }
      : {},
  };
  const context = {
    getHandler: () => route.handler,
    getClass: () => route.cls,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  try {
    for (const guard of guards) await guard.canActivate(context);
    return 200;
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
}

async function reachable(role: Role, sub = '7'): Promise<string[]> {
  const open: string[] = [];
  for (const route of routes) {
    if (route.isPublic) continue;
    if ((await statusOf(route, { sub, role })) === 200) open.push(route.key);
  }
  return open;
}

describe('BE-05: gateway yo‘llari va rollar', () => {
  it('yo‘llar topildi', () => {
    // skaner ishlayotganini tekshiradi: BE-29 da eski do‘kon yo‘llari o‘chgach 190 ta yo‘l (2026-11-22)
    expect(routes.length).toBeGreaterThan(150);
  });

  it('har bir yo‘l ochiq (@Public), rolli (@Roles) yoki ANY_SIGNED_IN ro‘yxatida', () => {
    const open = routes
      .filter((route) => !route.isPublic && !route.roles?.length)
      .map((route) => route.key);
    expect(open).toEqual(ANY_SIGNED_IN);
  });

  it('TC6: tokensiz har bir yopiq yo‘l — 401', async () => {
    const statuses = new Map<string, number>();
    for (const route of routes.filter((r) => !r.isPublic))
      statuses.set(route.key, await statusOf(route));
    expect([...statuses.values()].every((status) => status === 401)).toBe(true);
    expect(statuses.get('GET /admin/leads')).toBe(401);
  });

  it('BE-70 TC8: eski do‘kon moliyasi yo‘llari o‘chirilgan (404), kunlik COD sverkasi qoldi', () => {
    const keys = [...new Set(routes.map((route) => route.key))];
    for (const key of [
      'GET /admin/finance/ledger',
      'GET /admin/finance/payouts',
      'GET /admin/finance/reports',
      'GET /admin/finance/reports/reconciliation',
      'POST /admin/finance/payouts/:id/approve',
      'POST /admin/finance/payouts/:id/hold',
      'POST /admin/finance/payouts/:id/release',
      'GET /admin/finance/commissions',
      'POST /admin/finance/commissions',
      'PATCH /admin/finance/commissions/:id',
    ])
      expect([key, keys.includes(key)]).toEqual([key, false]);
    expect(keys).toEqual(
      expect.arrayContaining([
        'GET /admin/finance/cod-reconciliation',
        'POST /admin/finance/cod-reconciliation/run',
      ]),
    );
  });

  it('BE-138 TC2: admin/dashboard, do‘kon Elchi marketi va impersonatsiya yo‘llari o‘chirilgan (404), admin panel yo‘llari qoldi', () => {
    const keys = [...new Set(routes.map((route) => route.key))];
    for (const key of [
      'GET /admin/dashboard',
      'POST /admin/integration/shops/:id/reprovision',
      'POST /admin/integration/markets/sync-tariffs',
      'POST /admin/users/:id/impersonate',
    ])
      expect([key, keys.includes(key)]).toEqual([key, false]);
    expect(keys).toEqual(
      expect.arrayContaining([
        'GET /admin/metrics',
        'POST /admin/integration/geo/sync',
        'GET /admin/integration/shipments',
        'GET /admin/integration/webhooks',
        'GET /admin/users',
        'PATCH /admin/users/:id/role',
      ]),
    );
  });

  it('BE-29 TC1: eski do‘kon yo‘llari ro‘yxatdan o‘chirilgan (404)', () => {
    const keys = [...new Set(routes.map((route) => route.key))];
    for (const key of [
      'GET /sellers/me',
      'POST /sellers/register',
      'GET /seller/orders',
      'GET /seller/returns',
      'GET /seller/finance/summary',
      'POST /products',
      'GET /products/:productId/variants',
      'GET /orders',
      'GET /admin/shops',
      'POST /admin/shops/:id/approve',
      'POST /files/upload',
      'GET /echo',
      'GET /storefront/shops',
    ])
      expect([key, keys.includes(key)]).toEqual([key, false]);
    expect(
      keys.filter((key) =>
        / \/(sellers?|shops|products|orders|returns|files|echo|inventory)(\/|$)/.test(
          key,
        ),
      ),
    ).toEqual([]);
  });

  it('TC6: eski do‘kon yo‘llari (LegacyRole) yangi rollarning hech biriga ochilmaydi — 403', async () => {
    const legacy = routes.filter(
      (route) =>
        !route.isPublic &&
        route.roles?.length &&
        route.roles.every((role) =>
          Object.values(LegacyRole).includes(role as LegacyRole),
        ),
    );
    // BE-29: eski do‘kon yo‘llari o‘chirildi; onlayn to‘lov (eski xaridor) qoldi
    expect(legacy.map((route) => route.key)).toEqual(
      expect.arrayContaining(['POST /payments']),
    );
    for (const route of legacy)
      for (const role of Object.values(Role))
        expect([
          route.key,
          role,
          await statusOf(route, { sub: '7', role }),
        ]).toEqual([route.key, role, 403]);
  });

  it('BE-18 TC7/TC10: eski ochiq mijoz yo‘llari va ochiq storefront API ro‘yxatdan o‘chirilgan (404)', () => {
    const keys = new Set(routes.map((route) => route.key));
    const closed = [
      'POST /checkout',
      'POST /checkout/delivery-preview',
      'POST /checkout/:orderId/confirm',
      'POST /orders/:orderId/refund',
      'POST /cart/merge',
      'POST /guest/merge',
      'GET /products',
    ];
    for (const key of closed)
      expect([key, keys.has(key)]).toEqual([key, false]);
    // BE-34: storefront API asosiy sayt uchun yangi modelda qayta ochildi — faqat shu ochiq yo‘llar
    expect(
      routes
        .filter((route) => / \/storefront(\/|$)/.test(route.key))
        .map((route) => [route.key, route.isPublic])
        .sort(),
    ).toEqual(
      [
        'DELETE /storefront/cart',
        'DELETE /storefront/cart/items/:id',
        'GET /storefront/back-in-stock', // BE-136
        'GET /storefront/banners',
        'GET /storefront/cart',
        'GET /storefront/collections', // BE-136
        'GET /storefront/order-status/:token', // BE-137
        'GET /storefront/products',
        'GET /storefront/products/:id',
        'PATCH /storefront/cart/items/:id',
        'POST /storefront/back-in-stock', // BE-136
        'POST /storefront/back-in-stock/code',
        'POST /storefront/back-in-stock/unsubscribe',
        'POST /storefront/cart/items',
        'POST /storefront/complaints', // BE-137
        'POST /storefront/orders',
        'POST /storefront/orders/confirm',
        'POST /storefront/repeat-offers/:token/open', // BE-109
      ]
        .map((key) => [key, true])
        .sort(),
    );
  });

  it.each(Object.keys(EXPECTED) as Role[])(
    'Har rol uchun guard: %s — faqat TZ jadvalidagi yo‘llar',
    async (role) => {
      expect(await reachable(role)).toEqual(
        [...EXPECTED[role]!, ...ANY_SIGNED_IN].sort((a, b) =>
          a.localeCompare(b),
        ),
      );
    },
  );

  it('sotuvchi kabineti yo‘llari bor (BE-11, BE-23, BE-28, BE-43)', () => {
    expect(EXPECTED[Role.AFFILIATE]).toEqual(
      expect.arrayContaining([
        'GET /affiliate/offers',
        'POST /affiliate/streams',
        'GET /affiliate/leads',
        'POST /affiliate/withdrawals',
        'POST /affiliate/api-keys',
      ]),
    );
  });

  it('BE-25 / FE-28: sinov postback, qator tafsiloti va qayta yuborish — faqat AFFILIATE', async () => {
    const keys = [
      'POST /affiliate/streams/:id/postback-test',
      'GET /affiliate/postbacks/:id',
      'POST /affiliate/postbacks/:id/retry',
      'GET /affiliate/capi-deliveries/:id',
    ];
    expect(EXPECTED[Role.AFFILIATE]).toEqual(expect.arrayContaining(keys));
    for (const role of Object.values(Role).filter((r) => r !== Role.AFFILIATE))
      expect((await reachable(role)).filter((k) => keys.includes(k))).toEqual(
        [],
      );
  });

  it('BE-25 / FE-07: balans harakatlari va kvitansiya — faqat AFFILIATE', async () => {
    const keys = [
      'GET /affiliate/balance/movements',
      'GET /affiliate/withdrawals/:id/receipt',
    ];
    expect(EXPECTED[Role.AFFILIATE]).toEqual(expect.arrayContaining(keys));
    for (const role of Object.values(Role).filter((r) => r !== Role.AFFILIATE))
      expect((await reachable(role)).filter((k) => keys.includes(k))).toEqual(
        [],
      );
  });

  it('BE-63 (TC4): soliq reestri — faqat FINANCE va SUPERADMIN (ADMIN 403); ma’lumotnoma — faqat AFFILIATE', async () => {
    const registry = [
      'GET /admin/finance/tax/withholding',
      'GET /admin/finance/tax/withholding/export',
    ];
    for (const role of Object.values(Role))
      expect(
        (await reachable(role)).filter((k) => registry.includes(k)),
      ).toEqual(
        role === Role.FINANCE || role === Role.SUPERADMIN ? registry : [],
      );
    const statement = ['GET /affiliate/income-statement'];
    expect(EXPECTED[Role.AFFILIATE]).toEqual(expect.arrayContaining(statement));
    for (const role of Object.values(Role).filter((r) => r !== Role.AFFILIATE))
      expect(
        (await reachable(role)).filter((k) => statement.includes(k)),
      ).toEqual([]);
  });

  it('BE-104: aylanma solig‘i hisoboti va eksporti — faqat FINANCE va SUPERADMIN (ADMIN 403)', async () => {
    const isTurnover = (k: string) =>
      k.startsWith('GET /admin/finance/tax/turnover');
    for (const role of Object.values(Role))
      expect((await reachable(role)).filter(isTurnover)).toHaveLength(
        role === Role.FINANCE || role === Role.SUPERADMIN ? 2 : 0,
      );
  });

  it('BE-124 (TC3): moliya hujjatlari — faqat FINANCE va SUPERADMIN; sotuvchi kvitansiyasi — faqat AFFILIATE', async () => {
    const finance = [
      'GET /admin/finance/operator-bonuses/pdf',
      'GET /admin/finance/withdrawals/:id/receipt',
    ];
    for (const role of Object.values(Role))
      expect(
        (await reachable(role)).filter((k) => finance.includes(k)),
      ).toEqual(
        role === Role.FINANCE || role === Role.SUPERADMIN ? finance : [],
      );
  });

  it('BE-125: yuridik va soliq hujjatlari — faqat FINANCE va SUPERADMIN (ADMIN, WHOLESALER — yo‘q)', async () => {
    const isLegal = (k: string) => k.startsWith('GET /admin/finance/legal/');
    for (const role of Object.values(Role))
      expect((await reachable(role)).filter(isLegal)).toHaveLength(
        role === Role.FINANCE || role === Role.SUPERADMIN ? 5 : 0,
      );
  });

  it('BE-65: sotuvchi sifati (`affiliate/quality`) — faqat AFFILIATE', async () => {
    const keys = ['GET /affiliate/quality'];
    expect(EXPECTED[Role.AFFILIATE]).toEqual(expect.arrayContaining(keys));
    for (const role of Object.values(Role).filter((r) => r !== Role.AFFILIATE))
      expect((await reachable(role)).filter((k) => keys.includes(k))).toEqual(
        [],
      );
  });

  it('BE-61: optovik buyurtmalari va qaytganlari — faqat WHOLESALER (admin, omborchi va boshqa rollar emas)', async () => {
    const keys = ['GET /wholesaler/orders', 'GET /wholesaler/returns'];
    expect(EXPECTED[Role.WHOLESALER]).toEqual(expect.arrayContaining(keys));
    expect(await reachable(Role.WHOLESALER)).toEqual(
      expect.arrayContaining(keys),
    );
    for (const role of Object.values(Role).filter(
      (r) => r !== Role.WHOLESALER,
    )) {
      const open = await reachable(role);
      expect([role, keys.filter((key) => open.includes(key))]).toEqual([
        role,
        [],
      ]);
    }
  });

  it('BE-99 (OPT-5): sotuv tahlili — faqat WHOLESALER (admin, omborchi va boshqa rollar emas)', async () => {
    const keys = ['GET /wholesaler/analytics'];
    expect(EXPECTED[Role.WHOLESALER]).toEqual(expect.arrayContaining(keys));
    expect(await reachable(Role.WHOLESALER)).toEqual(
      expect.arrayContaining(keys),
    );
    for (const role of Object.values(Role).filter(
      (r) => r !== Role.WHOLESALER,
    )) {
      const open = await reachable(role);
      expect([role, keys.filter((key) => open.includes(key))]).toEqual([
        role,
        [],
      ]);
    }
  });

  it('BE-140: vaqtinchalik parol almashtirilmaguncha va oferta tasdiqlanmaguncha faqat shu qadam yo‘llari ochiq', async () => {
    const always = [
      'GET /auth/me',
      'POST /auth/logout',
      'POST /auth/password/change',
    ];
    for (const role of [Role.AFFILIATE, Role.WHOLESALER, Role.OPERATOR_LEAD])
      expect(await reachable(role, 'vaqtinchalik-parol')).toEqual(always);
    expect(await reachable(Role.AFFILIATE, 'ofertasiz-sotuvchi')).toEqual([
      'GET /affiliate/profile',
      'GET /auth/me',
      'POST /affiliate/agreements',
      'POST /auth/logout',
      'POST /auth/password/change',
    ]);
  });

  it('BE-80: tasdiqlanmagan YaTT operatorga faqat ariza yo‘llari ochiq — qolgan har bir yopiq yo‘l 403', async () => {
    expect(await reachable(Role.OPERATOR_LEAD, 'tasdiqsiz-operator')).toEqual([
      'GET /auth/me',
      'GET /operator/application',
      'POST /auth/logout',
      'POST /auth/password/change',
      'POST /operator/application',
      'POST /operator/application/agreements',
      'POST /operator/application/document/link',
    ]);
  });

  it('BE-80: arizalarni faqat ADMIN va SUPERADMIN ko‘radi va hal qiladi', async () => {
    const isReview = (key: string) =>
      key.includes(' /admin/operator-applications');
    for (const role of Object.values(Role))
      expect([role, (await reachable(role)).filter(isReview).length]).toEqual([
        role,
        role === Role.ADMIN || role === Role.SUPERADMIN ? 6 : 0,
      ]);
  });

  it('BE-140: sotuvchi va optovik hisobini faqat SUPERADMIN ochadi', async () => {
    for (const role of Object.values(Role))
      expect([
        role,
        (await reachable(role)).includes('POST /admin/users'),
      ]).toEqual([role, role === Role.SUPERADMIN]);
  });

  it('TC2: AFFILIATE token bilan admin API — 403 (har bir /admin yo‘li)', async () => {
    const admin = routes.filter(
      (route) => !route.isPublic && route.key.includes(' /admin/'),
    );
    expect(admin.length).toBeGreaterThan(50);
    for (const route of admin)
      expect([
        route.key,
        await statusOf(route, { sub: '7', role: Role.AFFILIATE }),
      ]).toEqual([route.key, 403]);
  });

  it('ADMIN va SUPERADMIN: sotuvchi kabineti va eski yo‘llar yopiq; superadmin admin qila oladigan hamma narsani qiladi', async () => {
    const admin = await reachable(Role.ADMIN);
    const superadmin = await reachable(Role.SUPERADMIN);
    for (const open of [admin, superadmin]) {
      expect(open.filter((key) => key.includes(' /affiliate/'))).toEqual([]);
      expect(open).not.toContain('POST /payments');
    }
    expect(admin.filter((key) => !superadmin.includes(key))).toEqual([]);
    // TZ: «Lidni bron qilish» — admin emas; navbat xulosasi — ha
    expect(admin).not.toContain('POST /operator/leads/next');
    expect(admin).toContain('GET /operator/queue-summary');
    expect(superadmin).toContain('POST /operator/leads/next');
    // Pul tasdiqlash va bank fayli (aktlarni muzlatadi) — moliya va superadmin, admin emas
    expect(admin).not.toContain('POST /admin/finance/withdrawals/:id/approve');
    expect(admin).not.toContain('GET /admin/finance/settlements/bank-file');
    expect(admin).toContain('POST /admin/leads/:id/reopen');
    expect(admin.filter((key) => key.includes(' /admin/shops'))).toEqual([]);
    // BE-57: vakilga topshirish va imzolangan skan — jismoniy ish (omborchi, superadmin); qaror — admin, superadmin
    expect(admin).not.toContain(
      'POST /warehouse/wholesaler-returns/acts/:id/handover',
    );
    expect(admin).not.toContain(
      'POST /warehouse/wholesaler-returns/acts/:id/signed',
    );
    expect(admin).toContain('POST /warehouse/wholesaler-returns/acts');
    // BE-25 (FE-18): qabul akti va brak rasmi — jismoniy ish (omborchi, superadmin); admin faqat ko‘radi
    expect(admin).not.toContain('POST /warehouse/return-receipts/:id/scans');
    expect(admin).not.toContain('POST /warehouse/returns/:orderId/photos');
    expect(admin).toContain('GET /warehouse/return-receipts/:id/pdf');
    expect(admin).toContain(
      'POST /admin/inventory/lot-return-requests/:id/schedule',
    );
    expect(superadmin).toContain(
      'POST /warehouse/wholesaler-returns/acts/:id/handover',
    );
    // BE-48 (TC3): lid qoidalari — admin ko‘radi; o‘zgartirish va bekor qilish — faqat superadmin
    expect(admin).toContain('GET /admin/settings/leads');
    expect(admin).not.toContain('PUT /admin/settings/leads/:key');
    expect(admin).not.toContain('POST /admin/settings/leads/:key/cancel');
    expect(superadmin).toEqual(
      expect.arrayContaining([
        'GET /admin/settings/leads',
        'PUT /admin/settings/leads/:key',
        'POST /admin/settings/leads/:key/cancel',
      ]),
    );
    // BE-65: firibgarlik qoidalari — admin ko‘radi; o‘zgartirish va bekor qilish — faqat superadmin
    expect(admin).toContain('GET /admin/settings/fraud');
    expect(admin).not.toContain('PUT /admin/settings/fraud/:key');
    expect(admin).not.toContain('POST /admin/settings/fraud/:key/cancel');
    expect(superadmin).toEqual(
      expect.arrayContaining([
        'GET /admin/settings/fraud',
        'PUT /admin/settings/fraud/:key',
        'POST /admin/settings/fraud/:key/cancel',
      ]),
    );
    const warehouse = await reachable(Role.WAREHOUSE);
    expect(warehouse).not.toContain(
      'POST /admin/inventory/lot-return-requests/:id/schedule',
    );
    expect(warehouse).not.toContain(
      'POST /admin/inventory/lot-return-requests/:id/reject',
    );
    // BE-98: sotilmagan tovar ro‘yxati — omborchi ham; haftalik xabarni qo‘lda yuborish — admin va superadmin
    expect(warehouse).toContain('GET /admin/inventory/stale-lots');
    expect(warehouse).not.toContain('POST /admin/inventory/stale-lots/notify');
    expect(admin).toContain('POST /admin/inventory/stale-lots/notify');
    expect(superadmin).toContain('POST /admin/inventory/stale-lots/notify');
  });

  it('ADMIN va SUPERADMIN ro‘yxati qotirilgan (snapshot): yangi yo‘l yoki rol o‘zgarishi ko‘rib chiqiladi', async () => {
    expect({
      ADMIN: await reachable(Role.ADMIN),
      SUPERADMIN: await reachable(Role.SUPERADMIN),
    }).toMatchSnapshot();
  });

  it('bloklangan foydalanuvchi tokeni (authVersion eskirgan) har bir yopiq yo‘lda darhol 401 — rolsiz yo‘llarda ham; faqat logout ishlaydi', async () => {
    const logout = routes.find((r) => r.key === 'POST /auth/logout')!;
    expect(await statusOf(logout, { sub: BLOCKED, role: Role.AFFILIATE })).toBe(
      200,
    );
    for (const route of routes.filter((r) => !r.isPublic && r !== logout))
      expect([
        route.key,
        await statusOf(route, { sub: BLOCKED, role: Role.AFFILIATE }),
      ]).toEqual([route.key, 401]);
    expect(routes.filter((r) => ANY_SIGNED_IN.includes(r.key)).length).toBe(
      ANY_SIGNED_IN.length,
    );
  });

  it('bloklangan token: sotuvchi va operator yo‘llari 401, faol token — o‘tadi', async () => {
    const affiliate = routes.find(
      (route) => route.key === 'POST /affiliate/streams',
    )!;
    const operator = routes.find(
      (route) => route.key === 'POST /operator/leads/next',
    )!;
    expect(
      await statusOf(affiliate, { sub: BLOCKED, role: Role.AFFILIATE }),
    ).toBe(401);
    expect(
      await statusOf(operator, { sub: BLOCKED, role: Role.OPERATOR_LEAD }),
    ).toBe(401);
    expect(await statusOf(affiliate, { sub: '7', role: Role.AFFILIATE })).toBe(
      200,
    );
  });
});
