import { settingRepository } from '../repositories/setting.repository';
import { AppError } from '../../../shared/errors/AppError';

export class SettingService {
  async getAllSettings() {
    const settings = await settingRepository.getAll();
    const result: Record<string, any> = {};

    settings.forEach(s => {
      result[s.key] = {
        value: s.value,
        description: s.description,
        updatedBy: (s.updatedBy as any)?.fullName || 'System',
        updatedAt: s.updatedAt
      };
    });

    return result;
  }

  async getSetting(key: string) {
    const setting = await settingRepository.get(key);
    if (!setting) throw new AppError('Setting not found', 404);
    return setting;
  }

  async updateSetting(key: string, value: any, currentUserId: string, description?: string) {
    // Logic for specific keys validation could go here
    if (key === 'maxBarbers' && (typeof value !== 'number' || value < 1)) {
      throw new AppError('Invalid value for maxBarbers', 400);
    }

    return await settingRepository.set(key, value, currentUserId, description);
  }
}

export const settingService = new SettingService();
