import { expect, test } from 'vitest';
import { getUser } from '../src/users';

test('finds a customer by id', () => {
  expect(getUser('u1').name).toBe('Ada');
});

test('rejects an unknown id', () => {
  expect(() => getUser('nobody')).toThrow();
});
