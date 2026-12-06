/**
 * School staff: teachers, class teachers, admins and principals.
 *
 * Each staff member gets a login (user_id = employee_no "<school_code>SF0001"); the role chosen on save is the
 * login's role. Teachers / class teachers can be mapped to the subjects they teach per class (and section).
 * Class teachers live in trn_class_teachers (per year, any number of classes per teacher, see class-teacher.service):
 * a teacher given classes becomes a class teacher, and a class teacher with none becomes a teacher.
 *
 * Who may manage whom: superAdmin and admin -> any staff role; principal -> teachers and class teachers only.
 */
import { Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize, MstSchool, MstStaff, MstUser, ROLE_NAMES } from '../models';
import type { RoleName } from '../models';
import { MappingRow, staffRepository } from '../repositories/staff.repository';
import { schoolRepository } from '../repositories/school.repository';
import { userRepository } from '../repositories/user.repository';
import { HTTP_STATUS } from '../constants/http-status';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import type { FieldError } from '../middlewares/validate.middleware';
import { STAFF_ROLES, TEACHING_ROLES, staffRuleIssues } from '../validators/staff.validator';
import type {
  ClassTeacherClasses,
  ClassTeacherOf,
  SaveStaffInput,
  StaffListQuery,
  StaffPhoto,
  StaffRole,
  SubjectMappingInput,
  UpdateStaffInput,
} from '../validators/staff.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { classTeacherService, syncStaff } from './class-teacher.service';
import { locationService } from './location.service';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import { Credentials, maskAadhaar, newCredentials } from './student.service';
import { fileStorage, StoredFile } from './storage.service';

const EMPLOYEE_SEQUENCE_DIGITS = 4;
const PHOTO_FOLDER = 'staff-photos';

/** "HPS001" + 7 -> "HPS001SF0007". Past 9999 it simply grows to 5 digits. */
export const formatEmployeeNo = (schoolCode: string, sequence: number): string =>
  `${schoolCode}SF${String(sequence).padStart(EMPLOYEE_SEQUENCE_DIGITS, '0')}`;

/** "ABCDE1234F" -> "XXXXXX234F" */
const maskPan = (pan: string | null): string | null => (pan ? `${'X'.repeat(6)}${pan.slice(6)}` : null);

/** Login display name (mst_users.name is at most 150 characters). */
const fullName = (first: string, last: string | null | undefined): string => `${first} ${last ?? ''}`.trim().slice(0, 150);

export const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) =>
  assertSchoolAccessFor(headers, actor, 'You can only manage staff of your own school');

const badRequest = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);

const uniqueIndexHit = (error: unknown, needle: string): boolean => {
  if (!(error instanceof UniqueConstraintError)) return false;
  const original = (error as UniqueConstraintError & { original?: { message?: string } }).original;
  return [JSON.stringify(error.fields ?? {}), original?.message ?? '', ...error.errors.map((e) => e.path ?? '')].some(
    (text) => text.includes(needle),
  );
};

const duplicateError = (field: 'aadhar_no' | 'email_id') =>
  ApiError.conflict('Staff member already exists', [
    {
      field,
      message:
        field === 'aadhar_no'
          ? 'A staff member with this Aadhaar number already exists in this school'
          : 'A staff member with this email already exists in this school',
    },
  ]);

// ------------------------------------------------------------------ roles

/** Staff roles the actor may give to (or manage on) a staff record. */
export const manageableStaffRoles = async (actor: AuthTokenPayload): Promise<readonly StaffRole[]> => {
  if (await roleService.isSuperAdmin(actor.role_id)) return STAFF_ROLES;
  if (actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.ADMIN))) return STAFF_ROLES;
  if (actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.PRINCIPAL))) return TEACHING_ROLES;
  return [];
};

export const isStaffRole = (roleName: string): roleName is StaffRole =>
  (STAFF_ROLES as readonly string[]).includes(roleName);

const assertCanManageRole = async (actor: AuthTokenPayload, role: StaffRole, field = 'role'): Promise<void> => {
  const allowed = await manageableStaffRoles(actor);
  if (!allowed.includes(role)) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, `You cannot create or manage staff with the ${role} role`, [
      { field, message: `Roles you can manage: ${allowed.join(', ') || 'none'}` },
    ]);
  }
};

/** role name -> role_id for every staff role. */
const staffRoleIds = async (): Promise<Record<StaffRole, number>> =>
  Object.fromEntries(
    await Promise.all(STAFF_ROLES.map(async (role) => [role, await roleService.getRoleIdByName(role as RoleName)])),
  ) as Record<StaffRole, number>;

// ---------------------------------------------------------- linked records

export interface StaffReferences {
  department_id?: number | null;
  teacher_role_id?: number | null;
  subject_mappings?: SubjectMappingInput[] | null;
}

/** The single class_teacher_of (older clients) or the class_teacher_classes list, as one list; undefined = not sent. */
export const classListOf = (v: { class_teacher_of?: ClassTeacherOf | null; class_teacher_classes?: ClassTeacherClasses | null }): ClassTeacherClasses | undefined => {
  if (v.class_teacher_classes !== undefined) return v.class_teacher_classes ?? [];
  if (v.class_teacher_of !== undefined) return v.class_teacher_of ? [v.class_teacher_of] : [];
  return undefined;
};
const classFieldOf = (v: { class_teacher_classes?: unknown }) => (v.class_teacher_classes !== undefined ? 'class_teacher_classes' : 'class_teacher_of');

/**
 * Department, designation, classes, sections and subjects must be Active records of the school, and every
 * section must belong to its class. All problems are reported together.
 */
export const assertReferences = async (schoolId: number, refs: StaffReferences): Promise<void> => {
  const mappings = refs.subject_mappings ?? [];
  const classIds = [...new Set(mappings.map((m) => m.class_id))];
  const sectionIds = [...new Set(mappings.map((m) => m.section_id).filter((id): id is number => id !== undefined && id !== null))];
  const subjectIds = [...new Set(mappings.map((m) => m.subject_id))];

  const [departments, designations, classes, sections, subjects] = await Promise.all([
    staffRepository.activeDepartments(schoolId, refs.department_id ? [refs.department_id] : []),
    staffRepository.activeDesignations(schoolId, refs.teacher_role_id ? [refs.teacher_role_id] : []),
    staffRepository.activeClasses(schoolId, classIds),
    staffRepository.activeSections(sectionIds),
    staffRepository.activeSubjects(schoolId, subjectIds),
  ]);
  const classOk = new Set(classes.map((c) => c.class_id));
  const sectionClass = new Map(sections.map((s) => [s.section_id, s.class_id]));
  const subjectOk = new Set(subjects.map((s) => s.subject_id));

  const errors: FieldError[] = [];
  if (refs.department_id && departments.length === 0) {
    errors.push({ field: 'department_id', message: `Department ${refs.department_id} is not an active department of this school` });
  }
  if (refs.teacher_role_id && designations.length === 0) {
    errors.push({ field: 'teacher_role_id', message: `Teacher role ${refs.teacher_role_id} is not an active teacher role of this school` });
  }
  const checkClassSection = (prefix: string, classId: number, sectionId: number | null | undefined) => {
    if (!classOk.has(classId)) {
      errors.push({ field: `${prefix}.class_id`, message: `Class ${classId} is not an active class of this school` });
    } else if (sectionId !== undefined && sectionId !== null && sectionClass.get(sectionId) !== classId) {
      errors.push({ field: `${prefix}.section_id`, message: `Section ${sectionId} is not an active section of class ${classId}` });
    }
  };
  mappings.forEach((m, i) => {
    checkClassSection(`subject_mappings.${i}`, m.class_id, m.section_id);
    if (!subjectOk.has(m.subject_id)) {
      errors.push({ field: `subject_mappings.${i}.subject_id`, message: `Subject ${m.subject_id} is not an active subject of this school` });
    }
  });
  if (errors.length > 0) throw badRequest(errors);
};

const toMappingRows = (mappings: SubjectMappingInput[] | null | undefined): MappingRow[] =>
  (mappings ?? []).map((m) => ({ class_id: m.class_id, section_id: m.section_id ?? null, subject_id: m.subject_id }));

const savePhoto = (photo: StaffPhoto): Promise<StoredFile> =>
  fileStorage.save({ buffer: photo.buffer, folder: PHOTO_FOLDER, extension: photo.extension, contentType: photo.contentType });

// ---------------------------------------------------------------- response

/** API shape of a staff row loaded with staffRepository.findDetailsInSchool / findPageBySchool. */
type ClassLabel = { class_id: number; class_name: string; section_id: number | null; section_name: string | null; label: string };

/** `classes`: the staff member's classes as class teacher this year (from trn_class_teachers). */
export const toStaffResponse = (staff: MstStaff, classes: ClassLabel[] = []) => ({
  staff_id: staff.staff_id,
  employee_no: staff.employee_no,
  school_id: staff.school_id,
  role: staff.user?.role?.role_name ?? null,
  first_name: staff.first_name,
  last_name: staff.last_name,
  full_name: fullName(staff.first_name, staff.last_name),
  gender: staff.gender,
  dob: staff.dob,
  blood_group: staff.blood_group,
  marital_status: staff.marital_status,
  phone_no: staff.phone_no,
  alt_phone_no: staff.alt_phone_no,
  email_id: staff.email_id,
  aadhar_no: maskAadhaar(staff.aadhar_no),
  pan_no: maskPan(staff.pan_no),
  qualification: staff.qualification,
  experience_years: staff.experience_years,
  salary: staff.salary === null ? null : Number(staff.salary),
  department_id: staff.department_id,
  department_name: staff.department?.department_name ?? null,
  teacher_role_id: staff.teacher_role_id,
  designation: staff.designation?.teacher_role_name ?? null,
  joining_date: staff.joining_date,
  address: staff.address,
  state_id: staff.state_id,
  state_name: staff.state?.state_name ?? null,
  district_id: staff.district_id,
  district_name: staff.district?.district_name ?? null,
  city_id: staff.city_id,
  city_name: staff.city?.city_name ?? null,
  pin_code: staff.pin_code,
  photo_path: staff.photo_path,
  /** The first of class_teacher_classes (kept for older clients). */
  class_teacher_of: classes[0]
    ? { class_id: classes[0].class_id, class_name: classes[0].class_name, section_id: classes[0].section_id, section_name: classes[0].section_name }
    : null,
  class_teacher_classes: classes,
  subject_mappings: (staff.subjectMappings ?? []).map((m) => ({
    mapping_id: m.mapping_id,
    class_id: m.class_id,
    class_name: m.class?.class_name ?? null,
    section_id: m.section_id,
    section_name: m.section?.section_name ?? null,
    subject_id: m.subject_id,
    subject_name: m.subject?.subject_name ?? null,
    subject_code: m.subject?.subject_code ?? null,
  })),
  login: staff.user
    ? {
        id: staff.user.id,
        user_id: staff.user.user_id,
        status: staff.user.status,
        isemailsent: staff.user.isemailsent,
        lastlogin: staff.user.lastlogin,
      }
    : null,
  status: staff.status,
  created_by: staff.created_by,
  created_on: staff.created_on,
  updated_by: staff.updated_by,
  updated_on: staff.updated_on,
});

const loadResponse = async (staffId: number, schoolId: number) => {
  const staff = await staffRepository.findDetailsInSchool(staffId, schoolId);
  if (!staff) throw ApiError.internal(`Staff ${staffId} disappeared after saving`);
  const classes = await classTeacherService.classesByStaff(schoolId, [staffId]);
  return toStaffResponse(staff, classes.get(staffId));
};

// ------------------------------------------------------------------ create

/** The staff fields of a save, without the role and the mappings. */
export type StaffCoreFields = Omit<SaveStaffInput, 'role' | 'class_teacher_of' | 'class_teacher_classes' | 'subject_mappings'>;

export interface CreateStaffArgs {
  core: StaffCoreFields;
  role: StaffRole;
  /** This year's classes as class teacher (teachers and class teachers only). */
  classTeacherClasses?: ClassTeacherClasses | null;
  /** Which request field they came from, for errors. */
  classField?: string;
  subjectMappings?: SubjectMappingInput[] | null;
  photoKey?: string | null;
}

/** A teacher with classes is a class teacher, one without is a teacher; other roles stay as chosen. */
const finalRole = (role: StaffRole, classes: number): StaffRole =>
  TEACHING_ROLES.includes(role) ? (classes > 0 ? ROLE_NAMES.CLASS_TEACHER : ROLE_NAMES.TEACHER) : role;

export const staffService = {
  /**
   * Inserts the login and the staff row (and its mappings and class-teacher classes) inside `t`. Locks the
   * school row first, so concurrent saves for the school wait and each gets its own employee number.
   * The login's role is the final one: a teacher given classes is saved as a class teacher and the reverse.
   */
  async createStaff(
    args: CreateStaffArgs,
    headers: SchoolHeaders,
    credentials: Credentials,
    _roleId: number,
    actor: AuthTokenPayload,
    t: Transaction,
  ): Promise<{ staff: MstStaff; user: MstUser; school: MstSchool; role: StaffRole }> {
    const classes = args.classTeacherClasses ?? [];
    const role = finalRole(args.role, classes.length);
    const roleId = await roleService.getRoleIdByName(role);
    const school = await schoolRepository.findByIdForUpdate(headers.school_id, t);
    if (!school || school.school_code !== headers.school_code) {
      throw badRequest([{ field: 'headers.school_code', message: 'school_id and school_code do not match any school' }]);
    }
    // Re-checked under the lock: another request may have saved the same person meanwhile.
    if (await staffRepository.valueUsedByOther(school.school_id, 'aadhar_no', args.core.aadhar_no, undefined, t)) {
      throw duplicateError('aadhar_no');
    }
    if (await staffRepository.valueUsedByOther(school.school_id, 'email_id', args.core.email_id, undefined, t)) {
      throw duplicateError('email_id');
    }

    const sequence = (await userRepository.maxUserIdSequence(`${school.school_code}SF`, t)) + 1;
    const employeeNo = formatEmployeeNo(school.school_code, sequence);
    const user = await userRepository.create(
      {
        user_id: employeeNo,
        password: credentials.passwordHash,
        name: fullName(args.core.first_name, args.core.last_name),
        emailid: args.core.email_id,
        isemailsent: false,
        ischangepassword: false,
        school_id: school.school_id,
        role_id: roleId,
        status: 'Active',
      },
      t,
    );
    const staff = await staffRepository.create(
      {
        ...args.core,
        salary: args.core.salary === undefined ? null : args.core.salary.toFixed(2),
        school_id: school.school_id,
        employee_no: employeeNo,
        user_id: user.id,
        photo_path: args.photoKey ?? null,
        status: 'Active',
        created_by: actor.id,
        updated_by: actor.id,
      },
      t,
    );
    await staffRepository.replaceMappings(staff.staff_id, school.school_id, toMappingRows(args.subjectMappings), actor.id, t);
    if (classes.length) {
      await classTeacherService.setTeacherClasses(school.school_id, staff.staff_id, classes, { field: args.classField ?? 'class_teacher_classes' }, actor.id, t);
    }
    return { staff, user, school, role };
  },

  /** POST /saveStaffDetails: staff record + login (emailed). Optional photo. */
  async saveStaffDetails(input: SaveStaffInput, photo: StaffPhoto | undefined, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    await assertCanManageRole(actor, input.role);
    const { role, class_teacher_of: _cto, class_teacher_classes: _ctc, subject_mappings: subjectMappings, ...core } = input;
    const classTeacherClasses = classListOf(input) ?? [];

    const [, , aadharTaken, emailTaken, roleId] = await Promise.all([
      locationService.assertLocation(core),
      assertReferences(school.school_id, {
        department_id: core.department_id,
        teacher_role_id: core.teacher_role_id,
        subject_mappings: subjectMappings,
      }),
      staffRepository.valueUsedByOther(school.school_id, 'aadhar_no', core.aadhar_no),
      staffRepository.valueUsedByOther(school.school_id, 'email_id', core.email_id),
      roleService.getRoleIdByName(role),
    ]);
    if (aadharTaken) throw duplicateError('aadhar_no');
    if (emailTaken) throw duplicateError('email_id');

    // bcrypt and the file write happen before the transaction, so the school row is locked only briefly.
    const credentials = await newCredentials();
    const stored = photo ? await savePhoto(photo) : undefined;
    let created: Awaited<ReturnType<typeof staffService.createStaff>>;
    try {
      created = await sequelize.transaction((t) =>
        staffService.createStaff(
          { core, role, classTeacherClasses, classField: classFieldOf(input), subjectMappings, photoKey: stored?.key },
          headers,
          credentials,
          roleId,
          actor,
          t,
        ),
      );
    } catch (error) {
      if (stored) await fileStorage.delete(stored.key).catch(() => undefined);
      if (uniqueIndexHit(error, 'uq_mst_staff_school_aadhar')) throw duplicateError('aadhar_no');
      if (uniqueIndexHit(error, 'uq_mst_staff_school_email')) throw duplicateError('email_id');
      if (uniqueIndexHit(error, 'user_id') || uniqueIndexHit(error, 'employee_no')) {
        throw ApiError.conflict('A record was created at the same time by another request. Please try again.');
      }
      throw error;
    }

    const { staff, user, role: savedRole } = created;
    const emailSent = await mailService.sendStaffCredentials({
      to: staff.email_id,
      staffName: fullName(staff.first_name, staff.last_name),
      roleName: savedRole,
      schoolName: school.school_name,
      userId: user.user_id,
      password: credentials.plainPassword,
    });
    if (emailSent) await userRepository.markEmailSent(user.id);
    else logger.warn(`Staff ${staff.employee_no} saved but the credentials email was not sent`);

    return {
      staff: await loadResponse(staff.staff_id, school.school_id),
      login: {
        id: user.id,
        user_id: user.user_id,
        role: savedRole,
        status: user.status,
        email_sent: emailSent,
        // Only when the email failed, so staff can pass it on manually.
        ...(emailSent ? {} : { temporary_password: credentials.plainPassword }),
      },
    };
  },

  // -------------------------------------------------------------------- read

  /** GET /getStaffDetails: one page of the header school's staff. */
  async getStaffDetails(query: StaffListQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { rows, count } = await staffRepository.findPageBySchool({
      schoolId: school.school_id,
      page: query.page,
      limit: query.limit,
      search: query.search,
      roleId: query.role ? await roleService.getRoleIdByName(query.role) : undefined,
      departmentId: query.department_id,
      classId: query.class_id,
      status: query.status,
    });
    const classes = await classTeacherService.classesByStaff(school.school_id, rows.map((r) => r.staff_id));
    return {
      staff: rows.map((r) => toStaffResponse(r, classes.get(r.staff_id))),
      pagination: {
        page: query.page,
        limit: query.limit,
        total_records: count,
        total_pages: Math.ceil(count / query.limit),
      },
    };
  },

  /** GET /getStaffDetails/:id */
  async getStaffById(staffId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const staff = await staffRepository.findDetailsInSchool(staffId, school.school_id);
    if (!staff) throw ApiError.notFound(`Staff ${staffId} not found in this school`);
    const classes = await classTeacherService.classesByStaff(school.school_id, [staffId]);
    return toStaffResponse(staff, classes.get(staffId));
  },

  // ------------------------------------------------------------------ update

  /**
   * PUT /updateStaffDetails/:id. Partial: only fields sent (and different from what is stored) change.
   * - role: changes the login's role. Moving to a role without class / subject duties clears them.
   * - class_teacher_classes (or the older single class_teacher_of): this year's classes, the whole list ([] or null
   *   clears). Classes held by another teacher are refused (use /assignClassTeacher with replace). The role follows.
   * - subject_mappings: null or [] clears; a list replaces the whole list.
   * - Inactive, or a non-teaching role: the staff member's classes of this and later years are released.
   * - status: Inactive blocks the login, Active restores it.
   * - photo: replaces the stored one (the old file is deleted after the change is saved).
   */
  async updateStaffDetails(
    staffId: number,
    input: UpdateStaffInput,
    photo: StaffPhoto | undefined,
    headers: SchoolHeaders,
    actor: AuthTokenPayload,
  ) {
    const school = await assertSchoolAccess(headers, actor);
    const current = await staffRepository.findDetailsInSchool(staffId, school.school_id);
    if (!current) throw ApiError.notFound(`Staff ${staffId} not found in this school`);
    const currentRole = current.user?.role?.role_name ?? '';
    if (!isStaffRole(currentRole)) throw ApiError.internal(`Login of staff ${staffId} has no staff role`);
    await assertCanManageRole(actor, currentRole);
    if (input.role !== undefined) await assertCanManageRole(actor, input.role);

    const sentSomething = Object.values(input).some((v) => v !== undefined) || !!photo;
    if (!sentSomething) throw badRequest([{ field: 'body', message: 'Send at least one field or file to change' }]);

    // Class-teacher classes are compared on their own: the register (this year) against the list sent.
    const storedClasses = (await classTeacherService.classesByStaff(school.school_id, [staffId])).get(staffId) ?? [];
    const sentClasses = classListOf(input);
    const classKey = (list: { class_id: number; section_id?: number | null }[]) => list.map((c) => `${c.class_id}:${c.section_id ?? 0}`).sort().join(',');
    const classesChange = sentClasses !== undefined && classKey(sentClasses) !== classKey(storedClasses) ? sentClasses : undefined;
    const classField = classFieldOf(input);
    const { class_teacher_of: _cto, class_teacher_classes: _ctc, ...plainInput } = input;

    // What is stored, in the request's shape, to find the fields that really change.
    const stored = {
      ...current.get({ plain: true }),
      role: currentRole,
      salary: current.salary === null ? null : Number(current.salary),
      subject_mappings: (current.subjectMappings ?? []).map((m) => ({
        class_id: m.class_id,
        ...(m.section_id ? { section_id: m.section_id } : {}),
        subject_id: m.subject_id,
      })),
    } as Record<string, unknown>;
    const normalise = (key: string, v: unknown): string => {
      if (key === 'subject_mappings') {
        return JSON.stringify(toMappingRows(v as SubjectMappingInput[] | null).map((m) => [m.class_id, m.section_id, m.subject_id]).sort());
      }
      return JSON.stringify(v ?? null);
    };
    const changes = Object.fromEntries(
      Object.entries(plainInput).filter(([key, value]) => value !== undefined && normalise(key, value) !== normalise(key, stored[key])),
    ) as UpdateStaffInput;

    // Self-protection: nobody can change their own role or deactivate themselves.
    if (current.user_id === actor.id && (changes.role !== undefined || changes.status === 'Inactive')) {
      throw ApiError.forbidden('You cannot change your own role or deactivate yourself');
    }

    // Duties that the (new) role doesn't have are cleared, unless the request sets them (then the rules reject it).
    const newRole = changes.role ?? currentRole;
    // Class-teacher classes: a non-teaching role or leaving (Inactive) releases them; giving classes needs a teaching role.
    const releaseClasses = storedClasses.length > 0 && sentClasses === undefined && (!TEACHING_ROLES.includes(newRole) || changes.status === 'Inactive');
    if (changes.status === 'Inactive' && classesChange?.length) {
      throw badRequest([{ field: classField, message: 'An inactive staff member cannot be a class teacher' }]);
    }
    if (!TEACHING_ROLES.includes(newRole) && (stored.subject_mappings as unknown[]).length > 0 && input.subject_mappings === undefined) {
      changes.subject_mappings = [];
    }

    if (Object.keys(changes).length === 0 && !photo && classesChange === undefined && !releaseClasses) {
      return { staff: toStaffResponse(current, storedClasses), changed_fields: [] as string[] };
    }

    const merged = {
      ...stored,
      ...changes,
      class_teacher_classes: classesChange ?? (releaseClasses ? [] : storedClasses),
    } as Parameters<typeof staffRuleIssues>[0] & Record<string, unknown>;
    const changed = new Set(Object.keys(changes));
    const ruleIssues = staffRuleIssues(merged).filter((issue) => {
      if (issue.field === 'dob' || issue.field === 'joining_date') return changed.has('dob') || changed.has('joining_date');
      if (issue.field === 'alt_phone_no') return changed.has('phone_no') || changed.has('alt_phone_no');
      return true;
    });
    if (ruleIssues.length > 0) throw badRequest(ruleIssues);

    if (changes.state_id !== undefined || changes.district_id !== undefined || changes.city_id !== undefined) {
      await locationService.assertLocation(merged as unknown as { state_id: number; district_id: number; city_id: number });
    }
    await assertReferences(school.school_id, {
      department_id: changes.department_id,
      teacher_role_id: changes.teacher_role_id,
      subject_mappings: changes.subject_mappings,
    });
    if (changes.aadhar_no && (await staffRepository.valueUsedByOther(school.school_id, 'aadhar_no', changes.aadhar_no, staffId))) {
      throw duplicateError('aadhar_no');
    }
    if (changes.email_id && (await staffRepository.valueUsedByOther(school.school_id, 'email_id', changes.email_id, staffId))) {
      throw duplicateError('email_id');
    }

    const roleIds = changes.role ? await staffRoleIds() : null;
    const newPhoto = photo ? await savePhoto(photo) : undefined;
    let replacedPhoto: string | null = null;
    try {
      replacedPhoto = await sequelize.transaction(async (t) => {
        // Row lock, and re-checks under it, so two edits of the same staff member can't interleave.
        const row = await staffRepository.findInSchool(staffId, school.school_id, t);
        if (!row) throw ApiError.notFound(`Staff ${staffId} not found in this school`);

        const { role, subject_mappings: mappings, salary, ...columns } = changes;
        const oldPhoto = row.photo_path;
        await row.update(
          {
            ...columns,
            ...(salary !== undefined ? { salary: salary === null ? null : salary.toFixed(2) } : {}),
            ...(newPhoto ? { photo_path: newPhoto.key } : {}),
            updated_by: actor.id,
          },
          { transaction: t },
        );
        if (mappings !== undefined) {
          await staffRepository.replaceMappings(row.staff_id, school.school_id, toMappingRows(mappings), actor.id, t);
        }

        // The login follows the record: name, email, role and status.
        await userRepository.updateProfileById(
          row.user_id,
          {
            ...(changes.first_name !== undefined || changes.last_name !== undefined
              ? { name: fullName(row.first_name, row.last_name) }
              : {}),
            ...(changes.email_id !== undefined ? { emailid: changes.email_id } : {}),
            ...(role && roleIds ? { role_id: roleIds[role] } : {}),
          },
          t,
        );
        // Only Active <-> InActive is switched; a login put on Hold stays on Hold.
        if (changes.status === 'Inactive') await userRepository.updateStatusById(row.user_id, 'InActive', 'Active', t);
        if (changes.status === 'Active') await userRepository.updateStatusById(row.user_id, 'Active', 'InActive', t);

        // Class-teacher classes, then the role follows them (teacher <-> class teacher).
        if (releaseClasses) {
          await classTeacherService.releaseAll(school.school_id, staffId, changes.status === 'Inactive' ? 'Staff member made inactive' : `Role changed to ${newRole}`, actor.id, t);
        } else if (classesChange !== undefined) {
          await classTeacherService.setTeacherClasses(school.school_id, staffId, classesChange, { field: classField }, actor.id, t);
        } else if (role) {
          await syncStaff(school.school_id, [staffId], t);
        }
        return newPhoto ? oldPhoto : null;
      });
    } catch (error) {
      if (newPhoto) await fileStorage.delete(newPhoto.key).catch(() => undefined);
      if (uniqueIndexHit(error, 'uq_mst_staff_school_aadhar')) throw duplicateError('aadhar_no');
      if (uniqueIndexHit(error, 'uq_mst_staff_school_email')) throw duplicateError('email_id');
      throw error;
    }

    // Only after the change is committed: the old photo is no longer referenced.
    if (replacedPhoto) {
      await fileStorage
        .delete(replacedPhoto)
        .catch((err) => logger.warn(`Could not delete replaced file ${replacedPhoto}`, (err as Error).message));
    }

    return {
      staff: await loadResponse(staffId, school.school_id),
      changed_fields: [...Object.keys(changes), ...(classesChange !== undefined || releaseClasses ? ['class_teacher_classes'] : []), ...(photo ? ['photo_path'] : [])],
    };
  },
};
