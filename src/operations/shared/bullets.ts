/** A list for a message, cut short so that it cannot fill an answer by itself */
export function bullets(items: string[], max = 20): string {
  const shown = items.slice(0, max);
  if (items.length > max) shown.push(`${items.length - max} more`);
  return shown.map((item) => `  • ${item}`).join('\n');
}
