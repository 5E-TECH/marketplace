import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** BE-136: to‘plamdagi mahsulot va uning o‘rni (0 dan). To‘plam yoki mahsulot o‘chsa — qator ham o‘chadi (FK). */
@Entity('collection_item')
@Index('idx_catalog_collection_item_product', ['productId'])
export class CollectionItem {
  @PrimaryColumn({ name: 'collection_id', type: 'bigint' })
  collectionId: string;

  @PrimaryColumn({ name: 'product_id', type: 'bigint' })
  productId: string;

  @Column({ type: 'integer' }) position: number;
}
