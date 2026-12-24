import { getUser } from './users';

export function describeActor(userId: string): string {
  const user = getUser(userId);
  return `${user.name} <${user.email}>`;
}
