source "$(dirname "$0")/../../setup.sh"

# Replaces the imports at the top of a file, which end at its first blank line
imports() {
  { cat; echo; sed '1,/^$/d' "$1"; } > imports.tmp
  mv imports.tmp "$1"
}
imports src/routes/account.ts <<'TS'
import { getUser, addUser, type User } from '../users';
import { formatPrice } from '../money';
import { type Message, sendMail } from '../mailer';
TS
imports src/routes/admin.ts <<'TS'
import { priceRange, summarize, groupByCurrency } from '../pricing';
import { largestOrders } from '../report';
import { type Order, allOrders } from '../orders';
import { describeActor } from '../audit';
TS
imports src/routes/cart.ts <<'TS'
import { getUser, addUser } from '../users';
import { toCents, formatPrice } from '../money';
import { checkout, type Cart } from '../checkout';
TS
imports src/routes/orders.ts <<'TS'
import * as users from '../users';
import { ordersFor, allOrders } from '../orders';
import { renderInvoice } from '../invoice';
import { notifyShipped } from '../notifications';
import { canManageStore } from '../auth';
TS
git -c user.name=eval -c user.email=eval@example.com commit -qam 'Work on the routes'
