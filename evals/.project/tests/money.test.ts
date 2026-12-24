import { expect, test } from 'vitest';
import { formatPrice } from '../src/money';

test('shows two decimals and the currency', () => {
  expect(formatPrice(1999, 'EUR')).toBe('19.99 EUR');
});
