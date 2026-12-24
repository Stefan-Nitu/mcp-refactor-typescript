export interface Message {
  to: string;
  subject: string;
  body: string;
}

const outbox: Message[] = [];

export function sendMail(message: Message): void {
  outbox.push(message);
}

export function sentMail(): readonly Message[] {
  return outbox;
}
