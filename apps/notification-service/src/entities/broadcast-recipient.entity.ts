import { Entity, PrimaryColumn } from 'typeorm';

/**
 * BE-87: ommaviy xabar qabul qiluvchisi — yuborish bosilgan paytdagi segment ro‘yxati. (xabar, sotuvchi) noyob:
 * bir xabar bir sotuvchiga bir marta. Yuborish `user_id` tartibida, `broadcast.cursor` dan keyingilari.
 */
@Entity('broadcast_recipient')
export class BroadcastRecipient {
  @PrimaryColumn({ name: 'broadcast_id', type: 'bigint' })
  broadcastId: string;

  @PrimaryColumn({ name: 'user_id', type: 'bigint' })
  userId: string;
}
