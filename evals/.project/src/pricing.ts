import type { Order } from './orders';

export function summarize(order: Order) {
  const total = order.lines.reduce((sum, line) => sum + line.cents, 0);
  return { id: order.id, total, currency: order.currency };
}

export function groupByCurrency(orders: Order[]) {
  const groups = new Map<string, Order[]>();
  for (const order of orders) {
    groups.set(order.currency, [...(groups.get(order.currency) ?? []), order]);
  }
  return groups;
}

export function priceRange(orders: Order[]) {
  if (orders.length === 0) return null;
  const totals = orders.map((order) => summarize(order).total);
  return { lowest: Math.min(...totals), highest: Math.max(...totals) };
}
