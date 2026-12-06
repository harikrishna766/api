import { ROLE_NAMES } from '../models';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import type { ResendLoginInput } from '../validators/login-details.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { mailService } from './mail.service';
import { assertSchoolAccess } from './school-access.service';
import { isStaffRole, manageableStaffRoles } from './staff.service';
import { newCredentials } from './student.service';

/** Family logins any staff user of the endpoint may re-send. Staff logins: see manageableStaffRoles. */
const FAMILY_ROLES = [ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT] as const;

export const loginDetailsService = {
  /**
   * Generates a new password for a parent, student or staff login of the header school and emails it to the login's
   * email. The user must change it at next login. The old password and all existing sessions stop working.
   * If the email fails, the new password is returned so staff can pass it on.
   */
  async resendLoginDetails(input: ResendLoginInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, 'You can only manage logins of your own school');
    const user = await userRepository.findInSchoolByUserId(input.user_id, school.school_id);
    const roleName = user?.role?.role_name;
    // Staff logins only for those who may manage that role (admin: any staff; principal: teachers / class teachers).
    const allowed =
      !!roleName &&
      ((FAMILY_ROLES as readonly string[]).includes(roleName) ||
        (isStaffRole(roleName) && (await manageableStaffRoles(actor)).includes(roleName)));
    if (!user || !roleName || !allowed || user.id === actor.id) {
      throw ApiError.notFound(`No login "${input.user_id}" in this school whose details you can re-send`);
    }

    const credentials = await newCredentials();
    await userRepository.resetGeneratedPassword(user.id, credentials.passwordHash);

    const emailSent = user.emailid
      ? await mailService.sendResetLogin({
          to: user.emailid,
          recipientName: user.name,
          loginKind: roleName,
          schoolName: school.school_name,
          userId: user.user_id,
          password: credentials.plainPassword,
        })
      : false;
    if (emailSent) await userRepository.markEmailSent(user.id);
    logger.info(`Login details reset for "${user.user_id}" by "${actor.user_id}" (email ${emailSent ? 'sent' : 'not sent'})`);

    return {
      user_id: user.user_id,
      role_name: roleName,
      emailid: user.emailid,
      email_sent: emailSent,
      // Only when the email could not be sent, so staff can pass it on manually.
      ...(emailSent ? {} : { temporary_password: credentials.plainPassword }),
    };
  },
};
