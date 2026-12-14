import { z } from 'zod';

const naira = z.number().int().min(0).max(1_000_000_000);

/** Structured result of classifying one user message. Every field is required (nullable) for strict JSON-schema output. */
export const intentSchema = z.object({
  intent: z.enum(['register_vendor', 'search', 'help', 'other']),
  itemDescription: z.string().max(500).nullable(),
  category: z.string().max(60).nullable(),
  area: z.string().max(80).nullable(),
  vendorName: z.string().max(80).nullable(),
  keywords: z.array(z.string().max(40)).max(12),
  priceMinNaira: naira.nullable(),
  priceMaxNaira: naira.nullable(),
});
export type Intent = z.infer<typeof intentSchema>;

export const imageSchema = z.object({
  description: z.string().max(300),
});
