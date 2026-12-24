import { sendMail } from '../mailer';
import { addUser, getUser, type User } from '../users';

export function register(email: string): User {
  const user = addUser(email);
  sendMail({ to: email, subject: 'Welcome', body: 'Thanks for signing up.' });
  return user;
}

export function showAccount(userId: string): string {
  const { name, email } = getUser(userId);
  return `${name} (${email})`;
}
