/** Postavka va akt raqami: `PS-000014`. */
export function shipmentNumber(id: string): string {
  return `PS-${String(id).padStart(6, '0')}`;
}
