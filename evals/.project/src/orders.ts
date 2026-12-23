export interface OrderLine {
  title: string;
  cents: number;
}

export interface Order {
  id: string;
  userId: string;
  currency: string;
  lines: OrderLine[];
}

const orders: Order[] = [
  {
    id: 'o1',
    userId: 'u1',
    currency: 'EUR',
    lines: [
      { title: 'Desk lamp', cents: 3900 },
      { title: 'Notebook', cents: 650 },
    ],
  },
  {
    id: 'o2',
    userId: 'u2',
    currency: 'SEK',
    lines: [{ title: 'Office chair', cents: 189000 }],
  },
];

export function allOrders(): Order[] {
  return orders;
}

export function ordersFor(userId: string): Order[] {
  return orders.filter((order) => order.userId === userId);
}
