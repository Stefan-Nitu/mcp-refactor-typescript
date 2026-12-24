source "$(dirname "$0")/../../setup.sh"

cat > src/shipping.ts <<'TS'
import { formatPrice, toCents } from './money';
import type { Order, OrderLine } from './orders';
import { getUser } from './users';
import { slugify } from './utils';

const FREE_FROM = 5000;
const EXPRESS_FEE = 1500;

type Region = 'eu' | 'world';

interface Parcel {
  weight: number;
}

function boxes(lines: OrderLine[]): number {
  return Math.ceil(lines.length / 4);
}

function weightOf(parcel: Parcel): number {
  return parcel.weight;
}

export function shippingCost(order: Order): number {
  const total = order.lines.reduce((sum, line) => sum + line.cents, 0);
  const count = order.lines.length;
  if (total >= FREE_FROM) return 0;
  return boxes(order.lines) * 490;
}

export function describeShipping(order: Order): string {
  const cost = shippingCost(order);
  const label = 'Shipping';
  return cost === 0 ? 'Free shipping' : formatPrice(cost, order.currency);
}
TS
cat > src/routes/shipping.ts <<'TS'
import { ordersFor } from '../orders';
import { describeShipping, shippingCost } from '../shipping';

export function showShipping(userId: string): string[] {
  return ordersFor(userId)
    .filter((order) => shippingCost(order) > 0)
    .map(describeShipping);
}
TS
git add -A
git -c user.name=eval -c user.email=eval@example.com commit -qm 'Add shipping costs'
