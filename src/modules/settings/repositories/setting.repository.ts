import { Setting, ISetting } from '../models/setting.model';

export class SettingRepository {
  async get(key: string) {
    return await Setting.findOne({ key });
  }

  async getValue(key: string, defaultValue: any = null) {
    const setting = await Setting.findOne({ key });
    return setting ? setting.value : defaultValue;
  }

  async set(key: string, value: any, updatedBy: string, description: string = '') {
    return await Setting.findOneAndUpdate(
      { key },
      {
        value,
        updatedBy,
        description,
        updatedAt: new Date()
      },
      { upsert: true, new: true }
    );
  }

  async getAll() {
    return await Setting.find({}).populate('updatedBy', 'fullName');
  }
}

export const settingRepository = new SettingRepository();
