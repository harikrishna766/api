import { ROLE_NAMES } from '../models';
import type { RoleName } from '../models';
import { roleRepository } from '../repositories/role.repository';
import { ApiError } from '../utils';

// Role ids never change after seeding, so cache name -> id for the life of the process.
const roleIdCache = new Map<string, number>();

export const roleService = {
  async getRoleIdByName(roleName: RoleName): Promise<number> {
    const cached = roleIdCache.get(roleName);
    if (cached !== undefined) return cached;

    const role = await roleRepository.findByName(roleName);
    if (!role) {
      throw ApiError.internal(`Role "${roleName}" is missing. Run "npm run migrate" to seed roles.`);
    }
    roleIdCache.set(roleName, role.role_id);
    return role.role_id;
  },

  /** The platform super admin: allowed on every endpoint and for every school. */
  async isSuperAdmin(roleId: number): Promise<boolean> {
    return roleId === (await roleService.getRoleIdByName(ROLE_NAMES.SUPER_ADMIN));
  },
};
