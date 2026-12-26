import {
  CustomerLeadRow,
  CustomerOrderDto,
  CustomerOrderRow,
  CustomerOrderStatus,
  LeadOrderStatus,
  LeadStatus,
} from '@app/common';

const BY_ORDER: Record<LeadOrderStatus, CustomerOrderStatus> = {
  [LeadOrderStatus.CONFIRMED]: CustomerOrderStatus.CONFIRMED,
  [LeadOrderStatus.PICKING]: CustomerOrderStatus.PREPARING,
  [LeadOrderStatus.PACKED]: CustomerOrderStatus.PREPARING,
  [LeadOrderStatus.HANDED_TO_ELCHI]: CustomerOrderStatus.IN_TRANSIT,
  [LeadOrderStatus.IN_TRANSIT]: CustomerOrderStatus.IN_TRANSIT,
  [LeadOrderStatus.DELIVERED]: CustomerOrderStatus.DELIVERED,
  [LeadOrderStatus.REMITTED]: CustomerOrderStatus.DELIVERED,
  [LeadOrderStatus.SETTLED]: CustomerOrderStatus.DELIVERED,
  [LeadOrderStatus.RETURN_REQUESTED]: CustomerOrderStatus.RETURN_REQUESTED,
  [LeadOrderStatus.REFUSED]: CustomerOrderStatus.RETURNED,
  [LeadOrderStatus.RETURNING]: CustomerOrderStatus.RETURNED,
  [LeadOrderStatus.RETURNED_GRADED]: CustomerOrderStatus.RETURNED,
  [LeadOrderStatus.CANCELLED]: CustomerOrderStatus.CANCELLED,
};

const BY_LEAD: Record<LeadStatus, CustomerOrderStatus> = {
  [LeadStatus.NEW]: CustomerOrderStatus.PENDING,
  [LeadStatus.BOOKED]: CustomerOrderStatus.PENDING,
  [LeadStatus.CALLBACK]: CustomerOrderStatus.PENDING,
  [LeadStatus.CONFIRMED]: CustomerOrderStatus.CONFIRMED,
  [LeadStatus.REJECTED]: CustomerOrderStatus.CANCELLED,
  [LeadStatus.NO_CONTACT]: CustomerOrderStatus.NO_CONTACT,
  // lead-service bu ikkalasini qaytarmaydi
  [LeadStatus.INVALID]: CustomerOrderStatus.CANCELLED,
  [LeadStatus.MERGED]: CustomerOrderStatus.CANCELLED,
};

/**
 * Ariza va (ochilgan bo‘lsa) buyurtmasidan mijoz javobi. Maydonlar birma-bir ko‘chiriladi: servis javobiga keyin
 * qo‘shilgan ichki maydon mijozga o‘tib ketmaydi (TC4). Buyurtma bo‘lsa tovar, narx va holat undan — operator
 * o‘zgartirgan yoki takroriy narx (BE-110) qo‘llangan bo‘lishi mumkin.
 */
export function customerOrderView(
  lead: CustomerLeadRow,
  order: CustomerOrderRow | undefined,
): CustomerOrderDto {
  const orderStatus = order?.status ?? lead.orderStatus;
  const items = (order?.items ?? lead.items).map((item) => ({
    productId: item.productId,
    name: item.name,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineTotal: item.unitPrice * item.quantity,
  }));
  return {
    id: lead.id,
    orderNumber: order?.orderNumber ?? null,
    createdAt: lead.createdAt,
    status: orderStatus ? BY_ORDER[orderStatus] : BY_LEAD[lead.status],
    items,
    itemsAmount: items.reduce((sum, item) => sum + item.lineTotal, 0),
    deliveryFee: order?.deliveryFee ?? null,
    totalAmount: order?.totalAmount ?? null,
    parcels: (order?.parcels ?? []).map((parcel) => ({
      trackingNumber: parcel.trackingNumber,
      trackingUrl: parcel.trackingUrl,
    })),
  };
}
