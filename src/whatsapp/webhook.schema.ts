import { z } from 'zod';

const message = z
  .object({
    id: z.string().min(1).max(256),
    from: z.string().regex(/^\d{5,20}$/),
    timestamp: z.string().optional(),
    type: z.string().min(1).max(32),
    text: z.object({ body: z.string().max(4096) }).optional(),
  })
  .passthrough();

const contact = z.object({
  wa_id: z.string(),
  profile: z.object({ name: z.string().max(256).optional() }).optional(),
});

const change = z.object({
  field: z.string(),
  value: z
    .object({
      metadata: z.object({ phone_number_id: z.string() }).optional(),
      contacts: z.array(contact).optional(),
      messages: z.array(message).optional(),
      statuses: z
        .array(
          z
            .object({
              status: z.string(),
              errors: z.array(z.object({ code: z.number(), title: z.string().optional() }).passthrough()).optional(),
            })
            .passthrough(),
        )
        .optional(),
    })
    .passthrough(),
});

export const webhookSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.object({ id: z.string(), changes: z.array(change) })),
});

export type WebhookPayload = z.infer<typeof webhookSchema>;
