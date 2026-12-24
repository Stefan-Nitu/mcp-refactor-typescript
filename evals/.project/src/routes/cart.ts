import { type Cart, checkout } from '../checkout';
import { formatPrice, toCents } from '../money';
import { getUser } from '../users';

export function showCart(userId: string, cart: Cart): string {
  const { total } = checkout(cart, getUser(userId));
  return `Total: ${formatPrice(toCents(total), cart.currency)}`;
}
