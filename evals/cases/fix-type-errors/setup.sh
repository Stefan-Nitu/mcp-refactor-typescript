source "$(dirname "$0")/../../setup.sh"

cat > src/report.ts <<'TS'
import type { Order } from './orders';
import { summarize } from './pricing';

export function largestOrders(orders: Order[], limit: string): string[] {
  return orders
    .map(summarize)
    .sort((a, b) => b.total - a.total)
    .slice(0, limit)
    .map((order) => `${order.id}: ${formatPrice(order.total, order.currency)}`);
}
TS
git -c user.name=eval -c user.email=eval@example.com commit -qam 'List the largest orders'
