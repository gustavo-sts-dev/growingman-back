import { FastifyReply, FastifyRequest } from 'fastify';
import { settingService } from '../services/setting.service';
import { updateSettingSchema, settingKeyParamSchema } from '../schemas/setting.schema';
import { z } from 'zod';

export class SettingController {
  async getAll(req: FastifyRequest, reply: FastifyReply) {
    // Only admin? Usually yes.
    const result = await settingService.getAllSettings();
    return reply.send(result);
  }

  async getByKey(req: FastifyRequest, reply: FastifyReply) {
    const { key } = req.params as z.infer<typeof settingKeyParamSchema>;
    const result = await settingService.getSetting(key);
    return reply.send(result);
  }

  async update(req: FastifyRequest, reply: FastifyReply) {
    const { key, value, description } = req.body as z.infer<typeof updateSettingSchema>;
    // Assume auth gives us user
    const currentUserId = (req.user as any).id;

    const result = await settingService.updateSetting(key, value, currentUserId, description);
    return reply.send(result);
  }
}

export const settingController = new SettingController();
