export interface User {
  id: string;
  name: string;
  email: string;
  tier: 'standard' | 'gold';
}

const users = new Map<string, User>([
  ['u1', { id: 'u1', name: 'Ada', email: 'ada@example.com', tier: 'gold' }],
  ['u2', { id: 'u2', name: 'Alan', email: 'alan@example.com', tier: 'standard' }],
]);

export function getUser(id: string): User {
  const user = users.get(id);
  if (!user) throw new Error(`Unknown user ${id}`);
  return user;
}

export function addUser(email: string): User {
  const id = `u${users.size + 1}`;
  const user: User = { id, name: email.split('@')[0], email, tier: 'standard' };
  users.set(id, user);
  return user;
}

export function listUsers(): User[] {
  return [...users.values()];
}
