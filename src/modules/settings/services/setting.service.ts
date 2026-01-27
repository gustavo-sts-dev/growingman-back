import { settingRepository } from '../repositories/setting.repository';
import { AppError } from '../../../shared/errors/AppError';

const DEFAULT_SETTINGS: Record<string, { value: any; description: string }> = {
  siteName: {
    value: "Icon Barber Shop",
    description: "Nome do estabelecimento exibido no sistema"
  },
  notificationSound: {
    value: "https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3",
    description: "Som de notificação padrão para novos agendamentos"
  },
  enableNotifications: {
    value: true,
    description: "Habilitar notificações sonoras no sistema"
  },
  maintenanceMode: {
    value: false,
    description: "Ativar modo de manutenção (apenas admins podem acessar)"
  },
  maxBookingsPerUser: {
    value: 3,
    description: "Número máximo de agendamentos ativos por cliente"
  }
};

export class SettingService {
  async getAllSettings() {
    const settings = await settingRepository.getAll();
    const result: Record<string, any> = {};

    // First populate with defaults
    Object.entries(DEFAULT_SETTINGS).forEach(([key, defaultData]) => {
      result[key] = {
        value: defaultData.value,
        description: defaultData.description,
        updatedBy: 'Sistema',
        updatedAt: new Date().toISOString()
      };
    });

    // Override with actual DB values
    settings.forEach(s => {
      result[s.key] = {
        value: s.value,
        description: s.description || result[s.key]?.description,
        updatedBy: (s.updatedBy as any)?.fullName || 'Sistema',
        updatedAt: s.updatedAt
      };
    });

    return result;
  }

  async getSetting(key: string) {
    const setting = await settingRepository.get(key);

    if (!setting) {
      if (key in DEFAULT_SETTINGS) {
        // Return default structure if not in DB but is a known setting
        return {
          key,
          ...DEFAULT_SETTINGS[key],
          updatedBy: null,
          updatedAt: new Date(),
          createdAt: new Date()
        };
      }
      throw new AppError('Setting not found', 404);
    }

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
