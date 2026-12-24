import { canManageStore } from '../auth';
import { renderInvoice } from '../invoice';
import { notifyShipped } from '../notifications';
import { ordersFor } from '../orders';
import * as users from '../users';

export function showOrders(userId: string): string {
  const customer = users.getUser(userId);
  const invoices = ordersFor(customer.id).map(renderInvoice);
  return [`Orders for ${customer.name}`, ...invoices].join('\n\n');
}

export function markShipped(
  actorId: string,
  userId: string,
  orderId: string,
): void {
  if (!canManageStore(actorId)) throw new Error('Not allowed');
  notifyShipped(userId, orderId);
}
