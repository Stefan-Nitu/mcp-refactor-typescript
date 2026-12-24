import { sendMail } from './mailer';
import { getUser } from './users';

export function notifyShipped(userId: string, orderId: string): void {
  const user = getUser(userId);
  sendMail({
    to: user.email,
    subject: `Order ${orderId} has shipped`,
    body: `Hi ${user.name}, your order is on its way.`,
  });
}
