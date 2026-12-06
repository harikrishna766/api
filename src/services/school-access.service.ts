import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type { SchoolHeaders } from '../validators/student.validator';
import { roleService } from './role.service';

/**
 * For endpoints that take the `school_id` / `school_code` headers.
 * The header school must exist, be active and match its code. School staff may only use their own school;
 * the super admin (no school of its own) may use any school.
 *
 * @param forbiddenMessage 403 message when the header school isn't the user's own.
 */
export const assertSchoolAccess = async (
  headers: SchoolHeaders,
  actor: AuthTokenPayload,
  forbiddenMessage = 'You can only access your own school',
) => {
  if (actor.school_id !== headers.school_id && !(await roleService.isSuperAdmin(actor.role_id))) {
    throw ApiError.forbidden(forbiddenMessage);
  }
  const school = await schoolRepository.findById(headers.school_id);
  if (!school || school.school_code !== headers.school_code) {
    throw ApiError.badRequest('Validation failed', [
      { field: 'headers.school_code', message: 'school_id and school_code do not match any school' },
    ]);
  }
  if (school.status !== 'Active') throw ApiError.forbidden('This school is inactive');
  return school;
};
