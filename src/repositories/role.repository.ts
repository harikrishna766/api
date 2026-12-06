import { Transaction } from 'sequelize';
import { MstRole } from '../models';

export const roleRepository = {
  findByName(roleName: string): Promise<MstRole | null> {
    return MstRole.findOne({ where: { role_name: roleName } });
  },

  async ensureExists(roleName: string, transaction?: Transaction): Promise<{ role: MstRole; created: boolean }> {
    const [role, created] = await MstRole.findOrCreate({
      where: { role_name: roleName },
      defaults: { role_name: roleName, status: 'Active' },
      transaction,
    });
    return { role, created };
  },
};
