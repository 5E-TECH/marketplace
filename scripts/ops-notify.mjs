// BE-74: tashqi serverdagi skriptlar (uptime-check, uptime-report) uchun ogohlantirish — health-monitor.mjs bilan bir xil
// payload `{service,status,detail,timestamp}` va bir xil ALERT_WEBHOOK_URL. Paketsiz: zaxira serveriga nusxalanadi.

/** @returns {Promise<boolean>} yetkazildimi (webhook yo'q yoki xato — false, chaqiruvchi keyin qayta urinadi) */
export async function notify(status, detail) {
  const url = process.env.ALERT_WEBHOOK_URL;
  const payload = {
    service: 'elchi-marketplace',
    status,
    detail,
    timestamp: new Date().toISOString(),
  };
  console.log(JSON.stringify(payload));
  if (!url) return false;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  } catch (error) {
    // xato matnida webhook manzili (ichida token bo'lishi mumkin) chiqmasin
    console.error(
      JSON.stringify({
        status: 'alert_failed',
        alertStatus: status,
        detail: error.name === 'Error' ? error.message : error.name,
      }),
    );
    return false;
  }
}

export function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

/** Oy (YYYY-MM) Toshkent vaqtida (UTC+5, yozgi vaqt yo'q) — jurnal fayli nomi. */
export function tashkentMonth(date) {
  return new Date(date.getTime() + 5 * 3_600_000).toISOString().slice(0, 7);
}
