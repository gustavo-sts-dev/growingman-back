import { z } from 'zod';

/**
 * Formato de `PushSubscription.toJSON()` do navegador. `expirationTime` vem no
 * objeto do browser mas não é usado no servidor — ignorado de propósito.
 */
export const subscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(255),
    auth: z.string().min(1).max(255),
  }),
});

export const unsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});
