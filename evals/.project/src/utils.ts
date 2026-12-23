export interface Config {
  port: number;
  currency: string;
}

const DEFAULTS: Config = { port: 3000, currency: 'EUR' };

export function parseConfig(source: string): Config {
  return { ...DEFAULTS, ...JSON.parse(source) };
}

export function slugify(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}
