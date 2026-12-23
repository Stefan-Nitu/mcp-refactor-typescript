import { expect, test, vi } from 'vitest';
import { register } from '../src/routes/account';

vi.mock('../src/mailer', () => ({ sendMail: vi.fn() }));

test('registers a new customer', () => {
  expect(register('grace@example.com').name).toBe('grace');
});
