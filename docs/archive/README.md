# Arxiv — eski hujjatlar (amalda emas)

2026-07…09 dagi ko‘p sotuvchili marketplace modeli (Uzum/Wildberries uslubi) uchun yozilgan. Lid-sotuv modeliga
o‘tilgach (TZ v2, 1-bo‘lim 3-qaror) amaldan chiqdi, BE-138 da shu papkaga ko‘chirildi. Tarix uchun saqlanadi:
yangilanmaydi, kod bunga mos emas.

**Amaldagi hujjatlar:** TZ v2 — private repo `Shodiyor-Ergashev/elchi-lid-sotuv` (kirish — egadan); API —
`docs/openapi.json`; qarorlar — `docs/BE-*.md`; DB — servis migratsiyalari va `docs/schema/00-bootstrap.sql`.

| Fayl | Nima edi | O‘rniga |
|---|---|---|
| `TZ.md`, `ADMIN_TZ.md`, `DESIGN_TZ.md` | 2026-07 texnik topshiriqlari | TZ v2; dizayn — `docs/dizayn/` |
| `MARKETPLACE_PLAN.md` | PRD: model, enum, holatlar | TZ v2, kod |
| `C1.46-SELLER-TARIFF.md` | Do‘kon tarifi va do‘kon Elchi marketi | BE-20: bitta platforma marketi (`docs/BE-138-ESKI-KOD.md`) |
| `C3.9-SELLER-FINANCE.md` | Do‘kon moliyasi (`/seller/finance/*`) | BE-22 ledgeri; yo‘llar BE-29, jadvallar BE-70 da o‘chgan |
| `schema.sql`, `schema/01…09-*.sql` | Qo‘lda yozilgan DDL (drawSQL uchun) | Migratsiyalar |
| `TRELLO_BOARD.md`, `trello-*.csv` | Eski doska va import fayllari | Trello doskasi |
| `trello-*.mjs`, `*-cards.mjs`, `card-descriptions*.mjs` | Eski doskaga yozadigan bir martalik skriptlar | — |

⚠️ `trello-*.mjs` ni **ishga tushirmang**: ular doskadagi kartalarni ko‘chiradi, tavsif va muddatlarini ustidan
yozadi. Yo‘llari (`docs/…`, `.env.trello`) ham eski joylashuv uchun.

Kod izohlaridagi `MARKETPLACE_PLAN §5/§6` va `ADMIN_TZ.md` havolalari — shu yerdagi fayllar.
