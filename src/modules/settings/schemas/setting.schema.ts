import { z } from 'zod';

export const updateSettingSchema = z.object({
  key: z.string().min(1),
  value: z.any(), // value can be anything (number, boolean, string)
  description: z.string().optional()
});

export const settingKeyParamSchema = z.object({
  key: z.string()
});
