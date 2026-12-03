export const maxOrderBid = 2147483647;

export function isValidOrderBid(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= maxOrderBid;
}
