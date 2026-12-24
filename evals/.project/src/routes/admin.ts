import { describeActor } from '../audit';
import { allOrders } from '../orders';
import { groupByCurrency, priceRange } from '../pricing';
import { largestOrders } from '../report';

export function dashboard(actorId: string): string {
  const orders = allOrders();
  const range = priceRange(orders);
  return [
    `Viewed by ${describeActor(actorId)}`,
    `Currencies: ${[...groupByCurrency(orders).keys()].join(', ')}`,
    range ? `Totals: ${range.lowest} to ${range.highest}` : 'No orders yet',
    ...largestOrders(orders, 5),
  ].join('\n');
}
