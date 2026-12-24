/**
 * BE-75: mashq uchun compose fayli. `docker compose … config --format json` (prod + docker-compose.restore.yml) stdin dan,
 * natija stdout ga: faqat ilova servislari va ular tayanadigan baza, navbat, MinIO (monitor, Caddy, tunnel yo'q).
 *
 * - Internetga ochiq tarmoq bo'lsa — xato: tiklangan bazadagi SMS, posilka, to'lov va postback navbati haqiqiy.
 * - Portlar ochilmaydi; server mashq o'rtasida qayta yonsa, tiklangan tizim o'zi ko'tarilmaydi (`restart: no`).
 * - `asbob` — nusxani ochadigan bir martalik konteyner: logsiz (ochiq baza Docker logiga yozilmasin), `up` da ko'tarilmaydi.
 */
import { readFileSync } from 'node:fs';

const [appImage] = process.argv.slice(2);
const { services, networks, volumes } = JSON.parse(readFileSync(0, 'utf8'));

const open = Object.keys(networks).filter((name) => !networks[name].internal);
if (open.length) {
  console.error(
    `XATO: ${open} tarmog‘i internetga ochiq — docker-compose.restore.yml da internal: true qiling`,
  );
  process.exit(1);
}

const wanted = new Set();
const keep = (name) => {
  if (wanted.has(name)) return;
  wanted.add(name);
  Object.keys(services[name].depends_on ?? {}).forEach(keep);
};
for (const [name, service] of Object.entries(services))
  if (service.image === appImage && name !== 'monitor') keep(name);

const stack = {};
for (const name of wanted) {
  const { build, ports, ...service } = services[name];
  stack[name] = { ...service, restart: 'no' };
}
stack.asbob = {
  ...stack['file-service'],
  profiles: ['asbob'],
  logging: { driver: 'none' },
};
console.log(JSON.stringify({ services: stack, networks, volumes }));
