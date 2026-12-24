import { expect, test, vi } from 'vitest';
import { sendMail } from './mailer';
import { notifyShipped } from './notifications';

vi.mock('./mailer');

test('emails the customer when an order ships', () => {
  notifyShipped('u1', 'o1');
  expect(sendMail).toHaveBeenCalledOnce();
});
