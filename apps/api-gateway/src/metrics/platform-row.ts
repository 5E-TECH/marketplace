import { PlatformLeadMetricsRowDto } from '@app/common';

/**
 * BE-55: BE-46 ko‘rsatkich qatorini aniq maydonlar bilan ko‘chiradi — RPC javobidagi ortiqcha maydon (masalan,
 * keyin qo‘shilgan ichki ma’lumot) admin va nazoratchi javobiga o‘tib ketmaydi.
 */
export function platformRow(
  row: PlatformLeadMetricsRowDto,
): PlatformLeadMetricsRowDto {
  return {
    key: String(row.key ?? ''),
    clicks: row.clicks ?? null,
    leads: row.leads ?? null,
    invalid: row.invalid ?? null,
    duplicates: row.duplicates ?? null,
    validLeads: row.validLeads ?? null,
    noContact: row.noContact ?? null,
    attempts: row.attempts ?? null,
    worked: row.worked ?? null,
    confirmed: row.confirmed ?? 0,
    delivered: row.delivered ?? 0,
    refused: row.refused ?? 0,
    validLeadRate: row.validLeadRate ?? null,
    approveRate: row.approveRate ?? null,
    saleRate: row.saleRate ?? null,
    lostLeadRate: row.lostLeadRate ?? null,
    firstCallMedianMinutes: row.firstCallMedianMinutes ?? null,
    averageCheck: row.averageCheck ?? null,
    upsellRate: row.upsellRate ?? null,
    affiliateIncome: row.affiliateIncome ?? null,
    epc: row.epc ?? null,
  };
}

/** Operator kesimidagi bo‘sh qator (lead-service `row(key, empty(), operator=true)` bilan bir xil). */
export function zeroOperatorRow(key: string): PlatformLeadMetricsRowDto {
  return {
    key,
    clicks: null,
    leads: null,
    invalid: null,
    duplicates: null,
    validLeads: null,
    noContact: null,
    attempts: 0,
    worked: 0,
    confirmed: 0,
    delivered: 0,
    refused: 0,
    validLeadRate: null,
    approveRate: null,
    saleRate: null,
    lostLeadRate: null,
    firstCallMedianMinutes: null,
    averageCheck: null,
    upsellRate: null,
    affiliateIncome: null,
    epc: null,
  };
}
