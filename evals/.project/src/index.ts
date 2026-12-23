import { receiveMessage, recentMessages } from './inbox';
import { register, showAccount } from './routes/account';
import { dashboard } from './routes/admin';
import { showCart } from './routes/cart';
import { markShipped, showOrders } from './routes/orders';
import { parseConfig } from './utils';

export const config = parseConfig('{ "port": 8080 }');

export const routes = {
  'POST /register': register,
  'GET /account': showAccount,
  'GET /cart': showCart,
  'GET /orders': showOrders,
  'POST /orders/shipped': markShipped,
  'GET /admin': dashboard,
  'GET /inbox': recentMessages,
  'POST /inbox': receiveMessage,
};
