# BE-85: Akademiya — kurslar, darslar, test va belgi (SOT-11)

Sotuvchi (AFFILIATE) video darslarni ko‘radi, test topshiradi; hamma dars ko‘rilgan va test chegaradan o‘tgan bo‘lsa —
kurs belgisi (badge). Kurs va darslarni admin kiritadi (ega qarori 2026-12-22, 9-savol: EQ-24 kutilmaydi).

## Qisqacha

| Nima | Qanday |
| --- | --- |
| Servis | **identity-service** [taklif] — sotuvchi hisobi, rollar va platforma sozlamalari shu yerda; lead-service ga tegilmaydi |
| Jadvallar | `identity.academy_course`, `academy_lesson`, `academy_question`, `academy_lesson_view`, `academy_attempt`, `academy_badge`. Migratsiya `1800000010850-academy` |
| Video | BE-08 mexanizmi (imzolangan POST policy → tekshiruv → ochiq papkaga ko‘chirish). Papkalar: `academy-uploads/<kurs>/` (yopiq, 1 kunda o‘chadi) → `academy/<kurs>/` (ochiq o‘qish) |
| Admin | ADMIN, SUPERADMIN: kurs, dars, savol CRUD; e’lon (`PUBLISHED`) / qoralama (`DRAFT`). Sotuvchiga 403 (TC3) |
| Sotuvchi | Faqat e’lon qilingan kurslar; «dars ko‘rildi»; progress; test; belgilar |
| To‘g‘ri javob | Faqat serverda (`correct_index`). Sotuvchi javoblarida yo‘q, natijada faqat ball (qabul 2) |
| Belgi | Hamma (o‘chirilmagan) dars ko‘rilgan **va** biror urinish ≥ chegara (TC1). O‘tmasa — belgi yo‘q, qayta urinish (TC2) |
| Chegara | `academyPassPercent`, sukut **80%** [taklif] — platforma sozlamasi (C6.2 mexanizmi, `PUT /admin/settings`) |
| Qayta urinish | `academyDailyAttempts`, sukut **kuniga 5** [taklif], `0` — cheksiz. Toshkent kuni. Tugasa 429 `ACADEMY_ATTEMPTS_EXHAUSTED` |
| Audit | `identity.activity_log`: `academy.course.create/update/status/delete`, `academy.lesson.*`, `academy.question.*` (`entityType = AcademyCourse`, `entityId` — kurs). `GET /admin/audit?entityType=AcademyCourse` |

## [taklif]lar

1. **Servis — identity-service.** Akademiya sotuvchining hisobiga bog‘liq (rol, belgi); platforma sozlamalari ham shu
   yerda. Alohida jadvallar, alohida modul (`apps/identity-service/src/academy/`), RPC — `identity.academy.*`.
2. **Chegara 80%** — `identity.platform_settings.academy_pass_percent` (1–100). Urinishga o‘sha paytdagi chegara yoziladi
   (`academy_attempt.pass_percent`): keyin chegara o‘zgarsa, eski o‘tgan urinish o‘tgan bo‘lib qoladi.
3. **Qayta urinish — kuniga 5 ta** (bir kurs, bir sotuvchi, Toshkent kuni), `0` — cheksiz. Cheksiz urinishda to‘g‘ri
   javoblarni ball orqali saralab topish mumkin — shuning uchun sukut chegarali. `PUT /admin/settings`
   (`academyDailyAttempts`, 0–100).
4. **Natijada faqat ball** — qaysi savol xato ekani aytilmaydi (aks holda to‘g‘ri javob 1–2 urinishda topiladi).
5. **Bitta to‘g‘ri javobli savol**, 2–6 variant, `correctIndex` 0 dan. Kursga 50 tagacha dars va 50 tagacha savol.
6. **Javobsiz savol — noto‘g‘ri.** Ball = to‘g‘ri / hamma savol × 100 (2 xonagacha pastga yaxlitlanadi).
7. **«Dars ko‘rildi» — ilova yuboradi** (video oxirigacha ko‘rilganda). Server ko‘rish vaqtini tekshirmaydi.
8. **Tartib ixtiyoriy:** test darslardan oldin ham topshirilishi mumkin; belgi ikkala shart bajarilgan paytda beriladi —
   oxirgi «ko‘rildi» yoki o‘tgan test bilan (javobda `badgeAwarded: true`).
9. **Belgi doimiy** — kurs keyin o‘zgarsa, qoralamaga o‘tsa yoki o‘chirilsa ham saqlanadi. Bir kursga bitta belgi
   (eng yuqori balli o‘tgan urinish bilan).
10. **E’lon** — kamida 1 dars va 1 savol (aks holda 409 `ACADEMY_COURSE_INCOMPLETE`). E’lon qilingan kursning oxirgi
    darsi yoki savoli o‘chirilmaydi (409) — avval qoralamaga.
11. **O‘chirish yumshoq** (`deleted_at`): ko‘rishlar, urinishlar, belgilar saqlanadi; video fayllar o‘chiriladi.
12. **Video almashtirish** — darsni o‘chirib, yangisini qo‘shish (PATCH faqat nom, tavsif, davomiylik, tartib).
13. **Video ochiq havolada** (kreativlar kabi) — o‘quv videosi maxfiy emas. Hajm — `ACADEMY_VIDEO_MAX_MB` (sukut 500 MB),
    turlar — `CREATIVE_VIDEO_TYPES` (mp4, webm). `.env` ga qo‘shish shart emas.

## API (frontend uchun)

Hammasi `/api/v1` ostida, Bearer token.

### Admin — ADMIN, SUPERADMIN

| Yo‘l | Nima |
| --- | --- |
| `GET /admin/academy/courses` | Kurslar (qoralama ham): `lessonCount`, `questionCount`, `badgeCount`, `status` |
| `POST /admin/academy/courses` | `{ title, description?, position? }` → kurs (qoralama) |
| `GET /admin/academy/courses/{id}` | Kurs + `lessons[]` + `questions[]` (`correctIndex` bilan) |
| `PATCH /admin/academy/courses/{id}` | `{ title?, description?, position? }` |
| `PUT /admin/academy/courses/{id}/status` | `{ status: "PUBLISHED" \| "DRAFT" }`; 409 — dars/savol yo‘q |
| `DELETE /admin/academy/courses/{id}` | Kursni o‘chirish (videolar ham) |
| `POST /admin/academy/courses/{id}/lessons/upload` | `{ contentType: "video/mp4", size }` → `{ url, fields, objectKey, expiresAt, maxSize }` |
| `POST /admin/academy/courses/{id}/lessons` | `{ title, description?, objectKey, durationSec?, position? }` → dars. Takroriy — o‘sha dars |
| `PATCH /admin/academy/lessons/{lessonId}` | `{ title?, description?, durationSec?, position? }` |
| `DELETE /admin/academy/lessons/{lessonId}` | Dars va videosi |
| `POST /admin/academy/courses/{id}/questions` | `{ text, options: string[2..6], correctIndex, position? }` |
| `PATCH /admin/academy/questions/{questionId}` | Xuddi shu maydonlar, ixtiyoriy |
| `DELETE /admin/academy/questions/{questionId}` | Savolni o‘chirish |
| `GET /admin/settings`, `PUT /admin/settings` | `academyPassPercent` (1–100), `academyDailyAttempts` (0–100). PUT da ixtiyoriy — berilmasa o‘zgarmaydi (PUT — faqat SUPERADMIN, C6.2) |

Video yuklash (BE-08 bilan bir xil): `upload` javobidagi `url` ga `multipart/form-data` — avval `fields` (o‘zgartirmasdan),
oxirida `file`; keyin `POST …/lessons` ga `objectKey`. Fayl tekshiriladi (tur, hajm, birinchi baytlar); mos kelmasa — 400.

### Sotuvchi — AFFILIATE

| Yo‘l | Nima |
| --- | --- |
| `GET /affiliate/academy/courses` | E’lon qilingan kurslar + `progress` |
| `GET /affiliate/academy/courses/{id}` | Kurs: `lessons[]` (`videoUrl`, `viewed`), `questions[]` (`id`, `text`, `options` — to‘g‘ri javobsiz), `progress` |
| `POST /affiliate/academy/lessons/{lessonId}/viewed` | «Dars ko‘rildi» → `{ lessonId, badgeAwarded, progress }` |
| `POST /affiliate/academy/courses/{id}/attempts` | `{ answers: [{ questionId, optionIndex }] }` → `{ attemptId, correct, total, scorePercent, passPercent, passed, badgeAwarded, progress }`. 429 — bugungi urinishlar tugadi |
| `GET /affiliate/academy/badges` | Belgilarim: `{ courseId, courseTitle, scorePercent, awardedAt }[]` |

`progress`: `{ lessonsTotal, lessonsViewed, bestScorePercent, testPassed, passPercent, attemptsLeftToday (null — cheksiz), badge }`.

## Testlar

| TC | Qayerda |
| --- | --- |
| TC1 hamma dars + test ≥ 80% → belgi | `apps/identity-service/src/academy/academy.integration.spec.ts` («TC1 / qabul 1», «test avval o‘tilgan…») |
| TC2 test o‘tmadi → belgi yo‘q, qayta urinish | o‘sha fayl («TC2»), kunlik chegara — 429 |
| TC3 AFFILIATE kurs yaratishga → 403 | `apps/api-gateway/src/academy/academy.http.spec.ts`, `route-roles.spec.ts` snapshot |
| Qabul 2: javoblar serverda, to‘g‘ri javob mijozda yo‘q | integration («qabul 2»), ball serverda hisoblanadi |
| Video (BE-08) | `apps/file-service/src/creative-file.service.spec.ts` («BE-85: akademiya dars videosi») |

## Qo‘lda tekshirish

```bash
# admin: kurs, savol, e’lon
curl -X POST -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
  -d '{"title":"Birinchi savdo"}' http://localhost:3000/api/v1/admin/academy/courses
# sotuvchi: kurs yaratishga urinish — 403
curl -X POST -H "Authorization: Bearer $AFFILIATE" -H 'Content-Type: application/json' \
  -d '{"title":"X"}' http://localhost:3000/api/v1/admin/academy/courses
```
