import { expect, test } from 'vitest';
import { parseConfig } from '../src/utils';

test('falls back to the default currency', () => {
  expect(parseConfig('{}').currency).toBe('EUR');
});
