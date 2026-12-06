/**
 * Shared by the student and student-class services:
 *  - who may see / change a student as parent or student
 *  - keeping the student's and parent's logins in step with the student's status
 */
import { Transaction } from 'sequelize';
import { ROLE_NAMES, MstParent, MstStudent } from '../models';
import type { MstStudentStatus } from '../models';
import { parentRepository } from '../repositories/parent.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { roleService } from './role.service';

/** Parent: own children only. Student: own record only. superAdmin: anyone. Always within the user's school. */
export const isOwnStudent = async (actor: AuthTokenPayload, student: MstStudent, parent: MstParent): Promise<boolean> => {
  if (await roleService.isSuperAdmin(actor.role_id)) return true;
  if (actor.school_id !== student.school_id) return false;
  if (actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.PARENT))) return parent.user_id === actor.id;
  if (actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.STUDENT))) {
    return student.st_registration_no === actor.user_id;
  }
  return false;
};

/** Is the user a parent or student login (as opposed to school staff)? */
export const isFamilyLogin = async (actor: AuthTokenPayload): Promise<boolean> => {
  const [parentRoleId, studentRoleId] = await Promise.all([
    roleService.getRoleIdByName(ROLE_NAMES.PARENT),
    roleService.getRoleIdByName(ROLE_NAMES.STUDENT),
  ]);
  return actor.role_id === parentRoleId || actor.role_id === studentRoleId;
};

/**
 * After a student's status changed:
 *  - the student login (user_id = registration number) follows it
 *  - Inactive blocks the parent login once none of the parent's students is Active; Active restores it
 * Only Active <-> InActive is switched; a login put on Hold stays on Hold.
 */
export const syncLoginsWithStatus = async (
  student: MstStudent,
  parent: MstParent,
  status: MstStudentStatus,
  transaction: Transaction,
): Promise<void> => {
  const studentRoleId = await roleService.getRoleIdByName(ROLE_NAMES.STUDENT);
  if (status === 'Inactive') {
    await userRepository.updateStatusByUserIdAndRole(student.st_registration_no, studentRoleId, 'InActive', 'Active', transaction);
    if ((await parentRepository.countOtherActiveStudents(parent.parent_id, student.id, transaction)) === 0) {
      await userRepository.updateStatusById(parent.user_id, 'InActive', 'Active', transaction);
    }
  } else {
    await userRepository.updateStatusByUserIdAndRole(student.st_registration_no, studentRoleId, 'Active', 'InActive', transaction);
    await userRepository.updateStatusById(parent.user_id, 'Active', 'InActive', transaction);
  }
};
