import { z } from 'zod';

export const updateSettingSchema = z.object({
  key: z.string().min(1),
  value: z.any(),
  description: z.string().optional()
});

export const settingKeyParamSchema = z.object({
  key: z.string()
});
