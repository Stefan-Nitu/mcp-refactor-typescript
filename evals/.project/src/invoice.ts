import { price, slugify } from './format';
import type { Order } from './orders';

export function renderInvoice(order: Order): string {
  return order.lines
    .map((line) => `${slugify(line.title)}: ${price(line.cents, order.currency)}`)
    .join('\n');
}
