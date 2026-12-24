import type { Order } from './orders';

export function renderReceiptV1(order: Order): string {
  return order.lines.map((line) => line.title).join(', ');
}
