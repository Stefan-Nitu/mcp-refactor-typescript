import { getUser } from './users';

export function canManageStore(userId: string): boolean {
  return getUser(userId).tier === 'gold';
}
