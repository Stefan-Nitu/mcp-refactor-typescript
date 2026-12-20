import type { z } from 'zod';

/**
 * Deliberately not zod's `ZodRawShape`, which resolves to the core `$ZodType`
 * and drops `.description` - the per-parameter descriptions are the only
 * documentation a model ever receives for a tool.
 */
export type ToolInputShape = Record<string, z.ZodType>;

export type ToolInputSchema = z.ZodObject<ToolInputShape>;

/**
 * Registration gets only these fields, so the cross-field rules a
 * `.superRefine()` adds do NOT run there: the SDK would report a broken one as
 * plain text, while `runOperation`, which re-validates against the full schema,
 * reports it in the server's JSON format. Shared with the tests so they cannot
 * pass against a shape that registration would never produce.
 */
export function toolInputShape(schema: ToolInputSchema): ToolInputShape {
  return schema.shape;
}
