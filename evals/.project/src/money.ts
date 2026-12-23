export const toCents = (amount: number) => Math.round(amount * 100);

export function formatPrice(cents: number, currency: string): string {
  return `${(cents / 100).toFixed(2)} ${currency}`;
}
