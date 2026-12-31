# BE-143 (1-qism): admin sotuvchilar reytingi

Holat: 2027-01-01. Migratsiya yo‘q, faqat o‘qish.

`GET /admin/seller-ratings` (ADMIN, SUPERADMIN) — FE-58 §3.1, karta TC1:

- Raqamlar BE-83 kunlik jadvalidan (`lead.affiliate_quality_daily`), qayta hisoblanmaydi: admin va sotuvchi (`GET /affiliate/quality`) bir xil raqamni ko‘radi.
- `day` sukut — oxirgi hisoblangan kun; kelajak — 400; hali hisoblanmagan kun — bo‘sh ro‘yxat, `computedAt` null, `rules` — hozirgi sozlama.
- `previous` — oldingi kun qatori (qatori yo‘q kun — null). `lowDays` — shu kun bilan tugaydigan ketma-ket LOW kunlar; qatori yo‘q kun ketma-ketlikni uzadi; 90 kundan ortiq orqaga qaralmaydi [taklif].
- Jazo — admin «Sotuvchilar» bilan bir xil: identity bloki (BLOCKED) > faol haq ushlash (HOLD) > 30 kun ichidagi ogohlantirish (WARNING).
- Ism, niqoblangan telefon, qidiruv (ism, telefon ≥ 4 raqam, ID) — identity dan. Identity javob bermasa raqamlar ko‘rinadi, ism null; qidiruv bilan esa xato qaytadi.
- `counts` — qidiruvdan keyin, sifat va jazo filtridan oldin. Saralash FE-58 mock bilan bir xil.

Keyingi qism: mijoz roziligi va profili (SF-13) — saytning API hujjati bo‘yicha.
