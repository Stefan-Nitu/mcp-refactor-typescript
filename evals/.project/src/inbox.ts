export interface CustomerMessage {
  from: string;
  text: string;
}

// Everything we recieve from customers, newest first.
const messages: CustomerMessage[] = [];

/** Called by the webhook when we recieve a message. */
export function receiveMessage(from: string, text: string): void {
  messages.unshift({ from, text });
}

// Support asked for this so agents recieve the latest context.
export function recentMessages(limit: number): CustomerMessage[] {
  return messages.slice(0, limit);
}
