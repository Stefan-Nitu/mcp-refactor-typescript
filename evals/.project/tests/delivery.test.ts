import { expect, test } from 'vitest';
import { sendMail, sentMail } from '../src/mailer';

test('keeps a copy of every message', () => {
  sendMail({ to: 'ada@example.com', subject: 'Hello', body: 'Hi Ada' });
  expect(sentMail()).toHaveLength(1);
});
