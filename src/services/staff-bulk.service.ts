/**
 * Excel bulk upload of staff: POST /bulkUploadStaff.
 * Each row is saved like POST /saveStaffDetails (same rules, same login), without photo or class / subject
 * mappings: set those afterwards with PUT /updateStaffDetails/:id.
 */
import { config as appConfig } from '../config/environment';
import { BULK_TEMPLATES } from '../constants/bulk-templates';
import { FieldError, formatZodError } from '../middlewares/validate.middleware';
import { sequelize } from '../models';
import type { RoleName } from '../models';
import { staffRepository } from '../repositories/staff.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import { readSheetRows } from '../utils/excel';
import { bulkStaffRowSchema } from '../validators/staff.validator';
import type { BulkStaffRow } from '../validators/staff.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { locationService } from './location.service';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { assertSchoolAccess, manageableStaffRoles, staffService } from './staff.service';
import type { StaffCoreFields } from './staff.service';
import { newCredentials } from './student.service';

/** "row 10.x" after "row 9.x": errors listed in file order. */
const sortByRow = (errors: FieldError[]) =>
  [...errors].sort((a, b) => Number(/\d+/.exec(a.field)?.[0] ?? 0) - Number(/\d+/.exec(b.field)?.[0] ?? 0));

/** An ApiError from the single-save logic, re-labelled with the Excel row it came from. */
const forRow = (rowNumber: number, error: ApiError): ApiError => {
  const details = Array.isArray(error.details)
    ? (error.details as FieldError[]).map((d) => ({ field: `row ${rowNumber}.${d.field}`, message: d.message }))
    : [{ field: `row ${rowNumber}`, message: error.message }];
  return new ApiError(error.statusCode, `Row ${rowNumber}: ${error.message}. Nothing was saved from this file`, details);
};

interface ValidRow {
  rowNumber: number;
  data: BulkStaffRow;
}

/** Sends the login emails after the response has gone out. Never throws. */
const sendLoginEmailsInBackground = (
  logins: Array<{ id: number; userId: string; to: string; staffName: string; roleName: string; password: string }>,
  schoolName: string,
  uploadedBy: string,
): void => {
  void (async () => {
    const results = await Promise.all(
      logins.map(async (login) => ({
        ...login,
        sent: await mailService.sendStaffCredentials(
          { to: login.to, staffName: login.staffName, roleName: login.roleName, schoolName, userId: login.userId, password: login.password },
          'background',
        ),
      })),
    );
    const sentIds = results.filter((r) => r.sent).map((r) => r.id);
    const failed = results.filter((r) => !r.sent).map((r) => r.userId);
    await userRepository.markEmailSent(sentIds);
    logger.info(`Staff bulk upload by ${uploadedBy}: ${sentIds.length} login email(s) sent, ${failed.length} failed`);
    if (failed.length > 0) logger.warn(`Staff login emails not sent (use POST /resendLoginDetails): ${failed.join(', ')}`);
  })().catch((error) => logger.error('Background staff login emails failed', (error as Error).message));
};

export const staffBulkService = {
  /**
   * All or nothing. Every row is checked first (field rules, roles the uploader may give, Aadhaar / email repeated
   * in the file or already in the school, department / designation names, state / district / city). If any row
   * fails, nothing is saved and every error is returned with its row. Then all rows are saved in one transaction.
   */
  async bulkUploadStaff(file: Buffer, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const template = BULK_TEMPLATES.staff;
    const rows = await readSheetRows(file, {
      required: template.columns.filter((c) => c.required).map((c) => c.name),
      optional: template.columns.filter((c) => !c.required).map((c) => c.name),
      sheetName: template.sheetName,
      maxRows: appConfig.upload.maxStaffBulkRows,
    });

    // 1. Field rules, row by row.
    const errors: FieldError[] = [];
    const valid: ValidRow[] = [];
    for (const row of rows) {
      const result = bulkStaffRowSchema.safeParse(row.values);
      if (result.success) valid.push({ rowNumber: row.rowNumber, data: result.data });
      else errors.push(...formatZodError(result.error, `row ${row.rowNumber}`));
    }

    // 2. Roles the uploader may give, and the same Aadhaar / email twice in the file.
    const allowedRoles = await manageableStaffRoles(actor);
    const firstRowOf = { aadhar_no: new Map<string, number>(), email_id: new Map<string, number>() };
    for (const { rowNumber, data } of valid) {
      if (!allowedRoles.includes(data.role)) {
        errors.push({ field: `row ${rowNumber}.role`, message: `You cannot create staff with the ${data.role} role` });
      }
      for (const field of ['aadhar_no', 'email_id'] as const) {
        const first = firstRowOf[field].get(data[field]);
        if (first === undefined) firstRowOf[field].set(data[field], rowNumber);
        else errors.push({ field: `row ${rowNumber}.${field}`, message: `${field} is repeated: already used in row ${first} of this file` });
      }
    }

    // 3. Already in the school, department / designation names, locations (each combination checked once).
    const unique = (values: Array<string | undefined>) => [...new Set(values.filter((v): v is string => !!v))];
    const [existingAadhar, existingEmail, departments, designations, locationErrors] = await Promise.all([
      staffRepository.existingValues(school.school_id, 'aadhar_no', valid.map((v) => v.data.aadhar_no)),
      staffRepository.existingValues(school.school_id, 'email_id', valid.map((v) => v.data.email_id)),
      staffRepository.activeDepartmentsNamed(school.school_id, unique(valid.map((v) => v.data.department_name))),
      staffRepository.activeDesignationsNamed(school.school_id, unique(valid.map((v) => v.data.designation))),
      (async () => {
        const byKey = new Map<string, FieldError[]>();
        const keys = [...new Set(valid.map(({ data }) => `${data.state_id}:${data.district_id}:${data.city_id}`))];
        await Promise.all(
          keys.map(async (key) => {
            const [state_id, district_id, city_id] = key.split(':').map(Number);
            try {
              await locationService.assertLocation({ state_id, district_id, city_id });
            } catch (error) {
              if (!(error instanceof ApiError) || !Array.isArray(error.details)) throw error;
              byKey.set(key, error.details as FieldError[]);
            }
          }),
        );
        return byKey;
      })(),
    ]);
    // Names compare case-insensitively, like the database collation.
    const departmentId = new Map(departments.map((d) => [d.department_name.toLowerCase(), d.department_id]));
    const designationId = new Map(designations.map((d) => [d.teacher_role_name.toLowerCase(), d.teacher_role_id]));

    const toSave: Array<{ rowNumber: number; role: BulkStaffRow['role']; core: StaffCoreFields }> = [];
    for (const { rowNumber, data } of valid) {
      if (existingAadhar.has(data.aadhar_no)) {
        errors.push({ field: `row ${rowNumber}.aadhar_no`, message: 'A staff member with this Aadhaar number already exists in this school' });
      }
      if (existingEmail.has(data.email_id)) {
        errors.push({ field: `row ${rowNumber}.email_id`, message: 'A staff member with this email already exists in this school' });
      }
      const deptId = data.department_name ? departmentId.get(data.department_name.toLowerCase()) : undefined;
      if (data.department_name && deptId === undefined) {
        errors.push({ field: `row ${rowNumber}.department_name`, message: `"${data.department_name}" is not an active department of this school` });
      }
      const desigId = data.designation ? designationId.get(data.designation.toLowerCase()) : undefined;
      if (data.designation && desigId === undefined) {
        errors.push({ field: `row ${rowNumber}.designation`, message: `"${data.designation}" is not an active teacher role of this school` });
      }
      for (const issue of locationErrors.get(`${data.state_id}:${data.district_id}:${data.city_id}`) ?? []) {
        errors.push({ field: `row ${rowNumber}.${issue.field}`, message: issue.message });
      }
      const { role, department_name: _d, designation: _g, ...rest } = data;
      toSave.push({ rowNumber, role, core: { ...rest, department_id: deptId, teacher_role_id: desigId } });
    }
    if (errors.length > 0) throw ApiError.badRequest('Validation failed', sortByRow(errors));

    // 4. Passwords hashed up front (in parallel, outside the transaction).
    const credentials = await Promise.all(toSave.map(() => newCredentials()));
    const roleIds = new Map<string, number>();
    for (const role of new Set(toSave.map((r) => r.role))) roleIds.set(role, await roleService.getRoleIdByName(role as RoleName));

    // 5. Save every row in one transaction, in file order.
    const saved = await sequelize.transaction(async (t) => {
      const out = [];
      for (const [i, row] of toSave.entries()) {
        try {
          const { staff, user, role } = await staffService.createStaff(
            { core: row.core, role: row.role },
            headers,
            credentials[i],
            roleIds.get(row.role) as number,
            actor,
            t,
          );
          out.push({ rowNumber: row.rowNumber, role, staff, user, password: credentials[i].plainPassword });
        } catch (error) {
          if (error instanceof ApiError) throw forRow(row.rowNumber, error);
          throw error;
        }
      }
      return out;
    });

    // 6. Emails after the response.
    sendLoginEmailsInBackground(
      saved.map((r) => ({
        id: r.user.id,
        userId: r.user.user_id,
        to: r.staff.email_id,
        staffName: `${r.staff.first_name} ${r.staff.last_name ?? ''}`.trim(),
        roleName: r.role,
        password: r.password,
      })),
      school.school_name,
      actor.user_id,
    );

    return {
      inserted_count: saved.length,
      emails: 'Login details are being emailed in the background. Check isemailsent, or use POST /resendLoginDetails.',
      staff: saved.map((r) => ({
        row: r.rowNumber,
        staff_id: r.staff.staff_id,
        employee_no: r.staff.employee_no,
        first_name: r.staff.first_name,
        last_name: r.staff.last_name,
        role: r.role,
        user_id: r.user.user_id,
      })),
    };
  },
};
