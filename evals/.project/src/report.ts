import { formatPrice } from './money';
import type { Order } from './orders';
import { summarize } from './pricing';

export function largestOrders(orders: Order[], limit: number): string[] {
  return orders
    .map(summarize)
    .sort((a, b) => b.total - a.total)
    .slice(0, limit)
    .map((order) => `${order.id}: ${formatPrice(order.total, order.currency)}`);
}
