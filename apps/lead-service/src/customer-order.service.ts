import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CUSTOMER_REPEAT_REJECTED,
  CustomerItemRow,
  CustomerLeadPage,
  CustomerLeadRow,
  CustomerOrderRepeatedDto,
  CustomerRepeatContactDto,
  CustomerRepeatInput,
  isLeadBigintId,
  LeadOrderStatus,
  LeadStatus,
  PHONE_UZ_PATTERN,
  SiteConfirmMode,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { SiteOrderService } from './site-order.service';

/** Mahsulot nomi — ko‘rinish ma’lumoti: katalog shu vaqtda javob bermasa ro‘yxat nomsiz ochiladi [taklif]. */
const NAMES_TIMEOUT_MS = 1_500;
const MAX_LIMIT = 50;

/**
 * Mijozga ko‘rinadigan ariza ($1 — tokendagi telefon). Dublikat o‘zi emas, asosiy arizasi ko‘rinadi; «Yaroqsiz» —
 * raqam xato yoki spam — ko‘rinmaydi [taklif]. BE-127 niqoblagan yozuv: telefoni `*…` niqob, `+998…` ga hech qachon teng emas.
 */
const VISIBLE = `l.phone_e164 = $1 AND NOT l.is_deleted AND l.merged_into_id IS NULL
  AND l.status NOT IN ('${LeadStatus.MERGED}', '${LeadStatus.INVALID}')`;
/** Faqat kerakli ustunlar: sotuvchi, sahifa, ism, manzil va haq bu servisdan chiqmaydi. */
const COLUMNS = `l.id::text AS id, l.status, l.order_status AS "orderStatus", l.created_at AS "createdAt",
  l.product_id::text AS "productId", l.quantity, l.sale_price::text AS "salePrice"`;

interface LeadRow {
  id: string;
  status: LeadStatus;
  orderStatus: LeadOrderStatus | null;
  createdAt: Date;
  productId: string;
  quantity: number;
  salePrice: string;
}

/** BE-107 (TZ 6.11 SAYT-3): mijozning arizalari va «Qayta buyurtma». Hamma so‘rov tasdiqlangan telefon bilan cheklangan. */
@Injectable()
export class CustomerOrderService {
  private readonly logger = new Logger(CustomerOrderService.name);

  constructor(
    private readonly db: DataSource,
    private readonly catalog: CatalogOfferClient,
    private readonly site: SiteOrderService,
  ) {}

  async list(input: {
    phone: string;
    page: number;
    limit: number;
  }): Promise<CustomerLeadPage> {
    const phone = verifiedPhone(input?.phone);
    const page = Math.max(1, Math.trunc(Number(input?.page)) || 1);
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(Number(input?.limit)) || 20),
    );
    const [rows, [{ total }]] = (await Promise.all([
      this.db.query(
        `SELECT ${COLUMNS} FROM lead.lead l WHERE ${VISIBLE}
          ORDER BY l.created_at DESC, l.id DESC LIMIT $2 OFFSET $3`,
        [phone, limit, (page - 1) * limit],
      ),
      this.db.query(
        `SELECT count(*)::int AS total FROM lead.lead l WHERE ${VISIBLE}`,
        [phone],
      ),
    ])) as [LeadRow[], Array<{ total: number }>];
    return { items: await this.view(rows), total };
  }

  /** Bitta ariza. Yo‘q va boshqa raqamniki — bir xil 404 (TC2). */
  async get(input: { phone: string; id: string }): Promise<CustomerLeadRow> {
    const row = await this.find(verifiedPhone(input?.phone), input?.id);
    return (await this.view([row]))[0];
  }

  /**
   * «Qayta buyurtma»: o‘sha tovarlar va soni bilan yangi sayt lidi — BE-34 yo‘lining o‘zi (joriy sayt narxi, LID-4
   * dublikat, qora ro‘yxat, IP va qurilma qoidalari). Telefon — faqat tokendagi.
   */
  async repeat(input: CustomerRepeatInput): Promise<CustomerOrderRepeatedDto> {
    const phone = verifiedPhone(input?.phone);
    const lead = await this.find(phone, input?.id);
    const items = (await this.itemsOf([lead])).get(lead.id)!;
    const { contact, confirmMode, consentVersion, deviceId } = input.dto;
    const order = {
      ...(contact ?? (await this.contactOf(lead.id))),
      phone,
      consentVersion,
      deviceId,
      // Eski manzil mijozga ko‘rsatilmaydi — uni operator so‘rab tasdiqlaydi, SMS havola bilan emas
      confirmMode: contact ? confirmMode : SiteConfirmMode.CALL,
    };
    const created = await this.site
      .create({
        order,
        lines: items.map(({ productId, quantity }) => ({
          productId,
          quantity,
        })),
        ip: input.ip,
        userAgent: input.userAgent,
        reuseActive: true,
      })
      .catch((error: unknown) => {
        // eski manzil kodi geo ro‘yxatidan chiqqan: mijoz yubormagan maydon o‘rniga — «manzil kiriting»
        throw !contact && isAddressError(error) ? contactRequired() : error;
      });
    const root = await this.root(phone, created.leadId);
    // 10-qoida spam to‘sig‘i (BE-141): 24 soatda 3 marta rad etilgan — ariza oxirgisiga qo‘shildi, operator qo‘ng‘iroq
    // qilmaydi, «qabul qilindi» deyilmaydi. Mijoz yana so‘ragani asosiy ariza tarixida qoladi.
    if (root?.status === LeadStatus.REJECTED)
      throw new ConflictException({
        message:
          'Bu buyurtma yaqinda bekor qilingan — hozir qayta buyurtma berib bo‘lmaydi',
        errorCode: CUSTOMER_REPEAT_REJECTED,
      });
    const id = root?.id ?? created.leadId;
    return {
      id,
      confirmMode: created.confirmMode,
      merged: created.reused === true || id !== created.leadId,
    };
  }

  private async find(phone: string, id: unknown): Promise<LeadRow> {
    const root = isLeadBigintId(id) ? await this.root(phone, id) : null;
    const [row] = root
      ? ((await this.db.query(
          `SELECT ${COLUMNS} FROM lead.lead l WHERE ${VISIBLE} AND l.id = $2`,
          [phone, root.id],
        )) as LeadRow[])
      : [];
    if (!row) throw new NotFoundException('Buyurtma topilmadi');
    return row;
  }

  /**
   * Dublikat ariza raqami (`POST /storefront/orders` javobida ham shunday bo‘lishi mumkin) → asosiy ariza. Zanjirning
   * hamma bo‘g‘ini shu telefonniki bo‘lishi shart.
   */
  private async root(
    phone: string,
    id: string,
  ): Promise<{ id: string; status: LeadStatus } | null> {
    const [root] = (await this.db.query(
      `WITH RECURSIVE up AS (
         SELECT l.id, l.status, l.merged_into_id AS next, 0 AS depth FROM lead.lead l
          WHERE l.id = $2 AND l.phone_e164 = $1 AND NOT l.is_deleted
         UNION ALL
         SELECT p.id, p.status, p.merged_into_id, up.depth + 1 FROM up
           JOIN lead.lead p ON p.id = up.next AND p.phone_e164 = $1 AND NOT p.is_deleted
          WHERE up.depth < 10
       )
       SELECT id::text AS id, status FROM up WHERE next IS NULL LIMIT 1`,
      [phone, id],
    )) as Array<{ id: string; status: LeadStatus }>;
    return root ?? null;
  }

  /** Avvalgi arizadagi ism va manzil (operator tuzatgan bo‘lsa — tuzatilgani); API lidida manzil bo‘lmasligi mumkin. */
  private async contactOf(leadId: string): Promise<CustomerRepeatContactDto> {
    const [row] = (await this.db.query(
      `SELECT name, region_soato AS "regionSoato", district_soato AS "districtSoato",
              address_line AS "addressLine", where_deliver AS "whereDeliver"
         FROM lead.lead WHERE id = $1`,
      [leadId],
    )) as Array<Record<keyof CustomerRepeatContactDto, string | null>>;
    if (Object.values(row).some((value) => !value?.trim()))
      throw contactRequired();
    return row as unknown as CustomerRepeatContactDto;
  }

  private async view(rows: LeadRow[]): Promise<CustomerLeadRow[]> {
    const items = await this.itemsOf(rows);
    const names = await this.names(
      // buyurtmaga aylangan arizada nom checkout nusxasidan olinadi
      rows
        .filter((row) => !row.orderStatus)
        .flatMap((row) => items.get(row.id)!),
    );
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      orderStatus: row.orderStatus,
      createdAt: new Date(row.createdAt).toISOString(),
      items: items.get(row.id)!.map((item) => ({
        ...item,
        name: item.name ?? names.get(item.productId) ?? null,
      })),
    }));
  }

  /** Tovar qatorlari: `lead_item` (sayt, qo‘shimcha tovar); u yo‘q bo‘lsa — lidning bitta tovari. */
  private async itemsOf(
    rows: LeadRow[],
  ): Promise<Map<string, CustomerItemRow[]>> {
    const out = new Map<string, CustomerItemRow[]>();
    const lines = rows.length
      ? ((await this.db.query(
          `SELECT lead_id::text AS "leadId", product_id::text AS "productId", product_name AS name,
                  quantity, sale_price::text AS "salePrice"
             FROM lead.lead_item WHERE lead_id = ANY($1::bigint[]) ORDER BY lead_id, position`,
          [rows.map((row) => row.id)],
        )) as Array<{
          leadId: string;
          productId: string;
          name: string;
          quantity: number;
          salePrice: string;
        }>)
      : [];
    for (const { leadId, salePrice, ...line } of lines)
      out.set(leadId, [
        ...(out.get(leadId) ?? []),
        { ...line, unitPrice: Number(salePrice) },
      ]);
    for (const row of rows) {
      const own = out.get(row.id);
      // birinchi qator soni — lidniki: operator uni tasdiqdan oldin o‘zgartiradi (lid kartasi bilan bir xil)
      if (own) own[0] = { ...own[0], quantity: row.quantity };
      else
        out.set(row.id, [
          {
            productId: row.productId,
            name: null,
            quantity: row.quantity,
            unitPrice: Number(row.salePrice),
          },
        ]);
    }
    return out;
  }

  private async names(items: CustomerItemRow[]): Promise<Map<string, string>> {
    const productIds = [
      ...new Set(
        items.filter((item) => !item.name).map((item) => item.productId),
      ),
    ];
    if (!productIds.length) return new Map();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('katalog javob bermadi')),
        NAMES_TIMEOUT_MS,
      );
    });
    try {
      const offers = await Promise.race([
        this.catalog.list({ productIds }),
        late,
      ]);
      return new Map(
        offers.map((offer) => [String(offer.productId), offer.name]),
      );
    } catch (error) {
      this.logger.warn(
        `Mahsulot nomlari olinmadi: ${(error as Error).message}`,
      );
      return new Map();
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Token telefoni; niqob (`*…`, BE-127) yoki bo‘sh qiymat bazaga yetmaydi. */
function verifiedPhone(value: unknown): string {
  if (typeof value !== 'string' || !PHONE_UZ_PATTERN.test(value))
    throw new NotFoundException('Buyurtma topilmadi');
  return value;
}

function contactRequired(): BadRequestException {
  return new BadRequestException({
    message: [
      'contact majburiy: avvalgi buyurtma manzilini ishlatib bo‘lmaydi',
    ],
  });
}

/** `LeadAddressService.resolve` xatosi: viloyat yoki tuman kodi noto‘g‘ri (xabar maydon nomi bilan boshlanadi). */
function isAddressError(error: unknown): boolean {
  if (!(error instanceof BadRequestException)) return false;
  const { message } = error.getResponse() as { message?: unknown };
  return /^(region|district)Soato\b/.test(String([message].flat()[0]));
}
