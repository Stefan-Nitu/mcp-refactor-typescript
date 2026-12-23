import type { User } from './users';

export interface Cart {
  currency: string;
  items: { title: string; price: number; quantity: number }[];
}

export function checkout(cart: Cart, customer: User) {
  const subtotal = cart.items.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0,
  );

  let discount = 0;
  if (customer.tier === 'gold') {
    discount = subtotal * 0.1;
  } else if (subtotal > 200) {
    discount = subtotal * 0.05;
  }

  return { subtotal, discount, total: subtotal - discount };
}
