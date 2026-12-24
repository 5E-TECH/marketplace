#!/usr/bin/env node
/**
 * BE-40: xabarlarni navbatdan navbatga ko‘chiradi, hech birini o‘chirmaydi. `switch-fresh-db.sh` shu bilan eski baza ID
 * lari yozilgan xabarlarni chetga oladi (`<navbat>.eski-<vaqt>`) va orqaga qaytganda joyiga qo‘yadi.
 *
 *   RABBITMQ_URL=amqp://... node scripts/rmq-move.mjs <manba>=<manzil> [<manba>=<manzil> …]
 *
 * Chetdagi navbat (nomida `.eski-` yoki `.yangi-`) kerak bo‘lsa ochiladi, bo‘shagach o‘chiriladi. Boshqa manzil bor
 * bo‘lishi shart: yo‘q navbatga yuborilgan xabarni RabbitMQ jim tashlab yuborardi. Tinglovchilar to‘xtagan bo‘lsin.
 * Faqat nom va son chiqadi: xabarda mijoz ma’lumoti, xatoda ulanish manzili bo‘lishi mumkin.
 */
import amqp from 'amqplib';

const BATCH = 200;
const aside = (queue) => /\.(eski|yangi)-\d+$/.test(queue);
const pairs = process.argv.slice(2).map((pair) => pair.split('='));

async function move(channel, from, to) {
  if (aside(to)) await channel.assertQueue(to, { durable: true });
  else await channel.checkQueue(to);
  let moved = 0;
  for (;;) {
    let last = null;
    for (let i = 0; i < BATCH; i++) {
      const message = await channel.get(from, { noAck: false });
      if (!message) break;
      channel.sendToQueue(to, message.content, {
        ...message.properties,
        persistent: true,
      });
      last = message;
      moved++;
    }
    if (!last) break;
    // broker nusxalarni qabul qilgandan keyingina asllari o‘chadi
    await channel.waitForConfirms();
    channel.ack(last, true);
  }
  if (aside(from))
    await channel.deleteQueue(from, { ifUnused: true, ifEmpty: true });
  return moved;
}

let step = 'ulanish';
try {
  if (!pairs.length || pairs.some((pair) => pair.length !== 2 || !pair[1]))
    throw new Error('juftliklar');
  const connection = await amqp.connect(process.env.RABBITMQ_URL);
  connection.on('error', () => undefined);
  const channel = await connection.createConfirmChannel();
  channel.on('error', () => undefined);
  for (const [from, to] of pairs) {
    step = from;
    console.log(`${from} → ${to}: ${await move(channel, from, to)}`);
  }
  await channel.close();
  await connection.close();
} catch (error) {
  console.error(`Xabarlar ko‘chmadi (${step}): ${error.code ?? 'xato'}`);
  process.exit(1);
}
