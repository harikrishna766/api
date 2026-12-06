import { Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize, ROLE_NAMES, MstParent, MstStudent, MstUser } from '../models';
import type { MstParentAttributes } from '../models';
import { parentRepository } from '../repositories/parent.repository';
import { schoolRepository } from '../repositories/school.repository';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import { studentRepository } from '../repositories/student.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, generatePassword, logger } from '../utils';
import { studentRuleIssues } from '../validators/student.validator';
import type {
  SaveStudentInput,
  SchoolHeaders,
  StudentFile,
  StudentFiles,
  StudentListQuery,
  UpdateStudentInput,
} from '../validators/student.validator';
import { hashPassword } from './auth.service';
import { LocationIds, locationService } from './location.service';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { fileStorage, StoredFile } from './storage.service';
import { isOwnStudent, syncLoginsWithStatus } from './student-access.service';
import { PlacementView, studentClassService } from './student-class.service';

const REGISTRATION_SEQUENCE_DIGITS = 4;

/** "HPS001" + 7 -> "HPS001ST0007". Past 9999 it simply grows to 5 digits. */
export const formatRegistrationNo = (schoolCode: string, sequence: number): string =>
  `${schoolCode}ST${String(sequence).padStart(REGISTRATION_SEQUENCE_DIGITS, '0')}`;

/** "234567890124" -> "XXXXXXXX0124" */
export const maskAadhaar = (aadhaarNo: string): string => `${'X'.repeat(aadhaarNo.length - 4)}${aadhaarNo.slice(-4)}`;

const duplicateStudentError = () =>
  ApiError.conflict('Student already exists', [
    { field: 'st_addhar_no', message: 'A student with this Aadhaar number already exists in this school' },
  ]);

const uniqueIndexHit = (error: unknown, needle: string): boolean => {
  if (!(error instanceof UniqueConstraintError)) return false;
  const original = (error as UniqueConstraintError & { original?: { message?: string } }).original;
  return [JSON.stringify(error.fields ?? {}), original?.message ?? '', ...error.errors.map((e) => e.path ?? '')].some(
    (text) => text.includes(needle),
  );
};

const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) =>
  assertSchoolAccessFor(headers, actor, 'You can only access students of your own school');

const assertLocation = (ids: LocationIds) => locationService.assertLocation(ids);

/** Request / response field name -> mst_parent column (parent, address, email). The API keeps its original field names. */
const PARENT_COLUMNS = {
  father_name: 'father_name',
  mother_name: 'mother_name',
  father_phone_no: 'father_ph_no',
  mother_phone_no: 'mother_ph_no',
  father_addhar_no: 'father_aadhar_no',
  mother_addhar_no: 'mother_aadhar_no',
  address: 'address',
  email_id: 'emailid',
} as const satisfies Record<string, keyof MstParentAttributes>;

type ParentField = keyof typeof PARENT_COLUMNS;
const PARENT_FIELDS = Object.keys(PARENT_COLUMNS) as ParentField[];
const isParentField = (field: string): field is ParentField => field in PARENT_COLUMNS;

/** The parent's details under the API field names (Aadhaar numbers unmasked; internal use only). */
const parentApiFields = (parent: MstParent): Record<ParentField, string> =>
  Object.fromEntries(PARENT_FIELDS.map((f) => [f, parent[PARENT_COLUMNS[f]]])) as Record<ParentField, string>;

/** Picks the parent fields out of the request and renames them to mst_parent columns. */
const toParentColumns = (input: Partial<Record<ParentField, string>>) =>
  Object.fromEntries(
    PARENT_FIELDS.filter((f) => input[f] !== undefined).map((f) => [PARENT_COLUMNS[f], input[f]]),
  ) as Partial<Pick<MstParentAttributes, (typeof PARENT_COLUMNS)[ParentField]>>;

/** "HPS001" + 7 -> "HPS001PA0007" (parent login user_id). */
export const formatParentUserId = (schoolCode: string, sequence: number): string =>
  `${schoolCode}PA${String(sequence).padStart(REGISTRATION_SEQUENCE_DIGITS, '0')}`;

const duplicateParentAadhaarError = (field: 'father_addhar_no' | 'mother_addhar_no') =>
  ApiError.conflict('Parent already exists', [
    { field, message: `Another family in this school already has this ${field.split('_')[0]} Aadhaar number` },
  ]);

/** Father's Aadhaar matches one family and mother's Aadhaar another: can't tell which family the student belongs to. */
const ambiguousParentError = () =>
  ApiError.conflict('Father and mother Aadhaar numbers belong to different families', [
    { field: 'father_addhar_no', message: 'This father Aadhaar number is registered with another family in this school' },
    { field: 'mother_addhar_no', message: 'This mother Aadhaar number is registered with another family in this school' },
  ]);

/** The existing family matching the father's or mother's Aadhaar, null if none. */
const findExistingParent = async (
  schoolId: number,
  input: Pick<SaveStudentInput, 'father_addhar_no' | 'mother_addhar_no'>,
  t?: Transaction,
): Promise<MstParent | null> => {
  const matches = await parentRepository.findByParentAadhaar(schoolId, input.father_addhar_no, input.mother_addhar_no, t);
  if (matches.length > 1) throw ambiguousParentError();
  return matches[0] ?? null;
};

/** On update: the changed father's / mother's Aadhaar must not belong to another family of the school. */
const assertParentAadhaarFree = async (
  schoolId: number,
  changes: UpdateStudentInput,
  parentId: number,
  t?: Transaction,
): Promise<void> => {
  const checks = [
    ['father_addhar_no', 'father_aadhar_no'],
    ['mother_addhar_no', 'mother_aadhar_no'],
  ] as const;
  for (const [field, column] of checks) {
    const value = changes[field];
    if (value !== undefined && (await parentRepository.aadhaarUsedByOther(column, schoolId, value, parentId, t))) {
      throw duplicateParentAadhaarError(field);
    }
  }
};

/** API shape of a mst_parent row. Aadhaar numbers are never returned in full. */
export const toParentResponse = (parent: MstParent) => ({
  parent_id: parent.parent_id,
  school_id: parent.school_id,
  father_name: parent.father_name,
  mother_name: parent.mother_name,
  father_ph_no: parent.father_ph_no,
  mother_ph_no: parent.mother_ph_no,
  father_aadhar_no: maskAadhaar(parent.father_aadhar_no),
  mother_aadhar_no: maskAadhaar(parent.mother_aadhar_no),
  address: parent.address,
  emailid: parent.emailid,
  created_on: parent.created_on,
  updated_on: parent.updated_on,
});

/**
 * API shape of a student row, with its mst_parent row nested as `parent` (same shape as /getParentDetails).
 * Aadhaar numbers are never returned in full.
 */
export const toStudentResponse = (
  student: MstStudent,
  parent: MstParent | null | undefined,
  currentClass: PlacementView | null = null,
) => ({
  id: student.id,
  st_registration_no: student.st_registration_no,
  school_id: student.school_id,
  school_code: student.school_code,
  first_name: student.first_name,
  st_dob: student.st_dob,
  gender: student.gender,
  blood_group: student.blood_group,
  parent_id: student.parent_id,
  st_addhar_no: maskAadhaar(student.st_addhar_no),
  nationality: student.nationality,
  religion: student.religion,
  caste: student.caste,
  state_id: student.state_id,
  district_id: student.district_id,
  city_id: student.city_id,
  pin_code: student.pin_code,
  admission_date: student.admission_date,
  join_class_id: student.join_class_id,
  /** Class, section and roll number in the school's current year; null when not placed. */
  current_class: currentClass,
  st_addhar_path: student.st_addhar_path,
  st_photo_path: student.st_photo_path,
  status: student.status,
  created_by: student.created_by,
  parent: parent ? toParentResponse(parent) : null,
});

export interface Credentials {
  plainPassword: string;
  passwordHash: string;
}

/** Prepared before the save transaction. `parent` is null when the family already has a login. */
export interface LoginCredentials {
  parent: Credentials | null;
  student: Credentials;
}

export interface LoginRoleIds {
  parent: number;
  student: number;
}

export const newCredentials = async (): Promise<Credentials> => {
  const plainPassword = generatePassword(10);
  return { plainPassword, passwordHash: await hashPassword(plainPassword) };
};

export const studentService = {
  /**
   * Partial update: only fields sent change. Rules that compare fields are re-checked on the merged record.
   * Parent fields (father_* / mother_*) are saved on the shared mst_parent row, so they change for siblings too.
   * A sent file replaces the stored one (the old file is deleted after the change is saved).
   */
  async updateStudentDetails(
    studentId: number,
    input: UpdateStudentInput,
    files: Partial<StudentFiles>,
    headers: SchoolHeaders,
    actor: AuthTokenPayload,
  ) {
    const school = await assertSchoolAccess(headers, actor);
    const current = await studentRepository.findInSchool(studentId, school.school_id, school.school_code);
    if (!current) throw ApiError.notFound(`Student ${studentId} not found in this school`);
    const currentParent = await parentRepository.findById(current.parent_id);
    if (!currentParent) throw ApiError.internal(`Parent ${current.parent_id} of student ${studentId} is missing`);

    // Fields that are sent and actually differ from what is stored.
    const stored: Record<string, unknown> = { ...current.get({ plain: true }), ...parentApiFields(currentParent) };
    const changes = Object.fromEntries(
      Object.entries(input).filter(([key, value]) => value !== undefined && value !== stored[key]),
    ) as UpdateStudentInput;
    const sentSomething = Object.values(input).some((v) => v !== undefined) || !!files.st_addhar || !!files.st_photo;
    if (!sentSomething) {
      throw ApiError.badRequest('Validation failed', [
        { field: 'body', message: 'Send at least one field or file to change' },
      ]);
    }
    // Everything sent equals what is stored: nothing to write.
    if (Object.keys(changes).length === 0 && !files.st_addhar && !files.st_photo) {
      return {
        student: {
          ...toStudentResponse(current, currentParent),
          updated_by: current.updated_by,
          updated_on: current.updated_on,
        },
        changed_fields: [] as string[],
      };
    }

    const merged = { ...stored, ...changes } as Parameters<typeof studentRuleIssues>[0] & LocationIds;
    // Only re-check rules touched by this edit, so e.g. a student who has since turned 26 can still get a new phone number.
    const changed = new Set(Object.keys(changes));
    const datesChanged = changed.has('st_dob') || changed.has('admission_date');
    const aadhaarChanged = ['st_addhar_no', 'father_addhar_no', 'mother_addhar_no'].some((f) => changed.has(f));
    const ruleIssues = studentRuleIssues(merged).filter((issue) =>
      issue.field.endsWith('addhar_no') ? aadhaarChanged : datesChanged,
    );
    if (ruleIssues.length > 0) throw ApiError.badRequest('Validation failed', ruleIssues);
    if (changes.state_id !== undefined || changes.district_id !== undefined || changes.city_id !== undefined) {
      await assertLocation(merged);
    }
    if (
      changes.st_addhar_no !== undefined &&
      (await studentRepository.aadhaarUsedByOther(school.school_id, school.school_code, changes.st_addhar_no, current.id))
    ) {
      throw duplicateStudentError();
    }
    await assertParentAadhaarFree(school.school_id, changes, currentParent.parent_id);

    const studentChanges = Object.fromEntries(Object.entries(changes).filter(([key]) => !isParentField(key)));
    const parentChanges = toParentColumns(changes);

    const saveFile = (file: StudentFile, folder: string) =>
      fileStorage.save({ buffer: file.buffer, folder, extension: file.extension, contentType: file.contentType });
    const saved: StoredFile[] = [];
    let replacedKeys: string[] = [];
    let updated: MstStudent;
    let updatedParent: MstParent;
    try {
      const aadhaarFile = files.st_addhar ? await saveFile(files.st_addhar, 'student-aadhaar') : undefined;
      if (aadhaarFile) saved.push(aadhaarFile);
      const photoFile = files.st_photo ? await saveFile(files.st_photo, 'student-photos') : undefined;
      if (photoFile) saved.push(photoFile);

      ({ updated, updatedParent, replacedKeys } = await sequelize.transaction(async (t) => {
        // Row lock, and re-check under it, so two edits of the same student can't interleave.
        const row = await studentRepository.findInSchool(studentId, school.school_id, school.school_code, t);
        if (!row) throw ApiError.notFound(`Student ${studentId} not found in this school`);
        const parent = await parentRepository.findById(row.parent_id, t);
        if (!parent) throw ApiError.internal(`Parent ${row.parent_id} of student ${studentId} is missing`);
        if (
          changes.st_addhar_no !== undefined &&
          (await studentRepository.aadhaarUsedByOther(school.school_id, school.school_code, changes.st_addhar_no, row.id, t))
        ) {
          throw duplicateStudentError();
        }
        await assertParentAadhaarFree(school.school_id, changes, parent.parent_id, t);

        const old = { aadhaar: row.st_addhar_path, photo: row.st_photo_path };
        await row.update(
          {
            ...studentChanges,
            ...(aadhaarFile ? { st_addhar_path: aadhaarFile.key } : {}),
            ...(photoFile ? { st_photo_path: photoFile.key } : {}),
            updated_by: actor.id,
          },
          { transaction: t },
        );
        if (Object.keys(parentChanges).length > 0) await parent.update(parentChanges, { transaction: t });

        // The parent login shows the father's name and email.
        await userRepository.updateProfileById(
          parent.user_id,
          {
            ...(changes.father_name !== undefined ? { name: changes.father_name } : {}),
            ...(changes.email_id !== undefined ? { emailid: changes.email_id } : {}),
          },
          t,
        );
        // Student login (user_id = registration number) shows the student's name and follows the student's status.
        const studentRoleId = await roleService.getRoleIdByName(ROLE_NAMES.STUDENT);
        if (changes.first_name !== undefined) {
          await userRepository.updateByUserIdAndRole(row.st_registration_no, studentRoleId, { name: changes.first_name }, t);
        }
        // Student logins use the parent's email, so a new email goes to every sibling's login too.
        if (changes.email_id !== undefined) {
          const siblings = await studentRepository.registrationNosOfParent(parent.parent_id, t);
          await userRepository.updateEmailOfLogins(siblings, studentRoleId, changes.email_id, t);
        }
        // Logins follow the student's status; in the current year an Inactive student is marked Left in their class.
        if (changes.status !== undefined) {
          await syncLoginsWithStatus(row, parent, changes.status, t);
          await studentClassService.onStudentStatusChange(row, changes.status, actor.id, t);
        }
        return {
          updated: row,
          updatedParent: parent,
          replacedKeys: [aadhaarFile ? old.aadhaar : null, photoFile ? old.photo : null].filter(
            (key): key is string => !!key,
          ),
        };
      }));
    } catch (error) {
      await Promise.all(saved.map((f) => fileStorage.delete(f.key).catch(() => undefined)));
      if (uniqueIndexHit(error, 'uq_mst_student_school_aadhaar')) throw duplicateStudentError();
      if (uniqueIndexHit(error, 'uq_mst_parent_school_father_aadhar')) throw duplicateParentAadhaarError('father_addhar_no');
      if (uniqueIndexHit(error, 'uq_mst_parent_school_mother_aadhar')) throw duplicateParentAadhaarError('mother_addhar_no');
      throw error;
    }

    // Only after the change is committed: the old files are no longer referenced.
    await Promise.all(
      replacedKeys.map((key) =>
        fileStorage.delete(key).catch((err) => logger.warn(`Could not delete replaced file ${key}`, (err as Error).message)),
      ),
    );

    return {
      student: {
        ...toStudentResponse(updated, updatedParent),
        updated_by: updated.updated_by,
        updated_on: updated.updated_on,
      },
      changed_fields: [
        ...Object.keys(changes),
        ...(files.st_addhar ? ['st_addhar_path'] : []),
        ...(files.st_photo ? ['st_photo_path'] : []),
      ],
    };
  },

  /** One page of the header school's students (newest first), for staff of that school. */
  async getStudentDetails(query: StudentListQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { rows, count } = await studentRepository.findPageBySchool({
      schoolId: school.school_id,
      schoolCode: school.school_code,
      page: query.page,
      limit: query.limit,
      search: query.search,
      classId: query.class_id,
      sectionId: query.section_id,
      status: query.status,
    });
    const placements = await studentClassService.currentPlacements(school.school_id, rows);

    return {
      students: rows.map((student) => {
        const { parent, ...studentFields } = toStudentResponse(student, student.parent, placements.get(student.id) ?? null);
        return {
          ...studentFields,
          state_name: student.state?.state_name ?? null,
          district_name: student.district?.district_name ?? null,
          city_name: student.city?.city_name ?? null,
          created_on: student.created_on,
          updated_on: student.updated_on,
          parent,
        };
      }),
      pagination: {
        page: query.page,
        limit: query.limit,
        total_records: count,
        total_pages: Math.ceil(count / query.limit),
      },
    };
  },

  /**
   * Saves a student. The family is identified by `father_addhar_no` OR `mother_addhar_no` within the school:
   *  - already in mst_parent: the student is linked to that parent; no new parent row or login, no email.
   *  - not found: a mst_parent row and a parent login ("<school_code>PA0001") are created and the login emailed.
   * A student login is always created: user_id = st_registration_no, `student` role, emailed to the parent's email.
   * No files: the Aadhaar copy and photo are uploaded later by the parent / student (uploadStudentDocuments).
   */
  async saveStudentDetails(input: SaveStudentInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);

    // Independent checks, run together (one round of DB queries instead of several in a row).
    const [, , duplicate, existingParent, parentRoleId, studentRoleId] = await Promise.all([
      assertLocation(input),
      studentClassService.checkPlacement(school.school_id, input.class_id, input.section_id),
      studentRepository.existsByAadhaar(school.school_id, school.school_code, input.st_addhar_no),
      findExistingParent(school.school_id, input),
      roleService.getRoleIdByName(ROLE_NAMES.PARENT),
      roleService.getRoleIdByName(ROLE_NAMES.STUDENT),
    ]);
    if (duplicate) throw duplicateStudentError();
    const roleIds: LoginRoleIds = { parent: parentRoleId, student: studentRoleId };

    // Hash outside the transaction (bcrypt is slow on purpose). Only hash a parent password when a new parent
    // login is likely needed; if a parent is created by someone else meanwhile, the existing one is used.
    const credentials: LoginCredentials = {
      parent: existingParent ? null : await newCredentials(),
      student: await newCredentials(),
    };

    let result: Awaited<ReturnType<typeof studentService.createStudentAndParent>>;
    try {
      result = await sequelize.transaction((t) =>
        studentService.createStudentAndParent(input, headers, credentials, roleIds, actor, t),
      );
    } catch (error) {
      if (uniqueIndexHit(error, 'uq_mst_student_school_aadhaar')) throw duplicateStudentError();
      if (uniqueIndexHit(error, 'uq_mst_parent_school_') || uniqueIndexHit(error, 'user_id')) {
        throw ApiError.conflict('A record was created at the same time by another request. Please try again.');
      }
      throw error;
    }

    const { student, parent, parentUser, plainPassword, studentUser, currentClass } = result;

    // Both emails at the same time (they go to the same address over the pooled SMTP connection).
    const mailCommon = {
      to: parent.emailid,
      parentName: parent.father_name,
      studentName: student.first_name,
      schoolName: school.school_name,
    };
    const [emailSent, studentEmailSent] = await Promise.all([
      plainPassword
        ? mailService.sendParentCredentials({ ...mailCommon, userId: parentUser.user_id, password: plainPassword })
        : Promise.resolve(false),
      mailService.sendStudentCredentials({
        ...mailCommon,
        userId: studentUser.user_id,
        password: credentials.student.plainPassword,
      }),
    ]);
    const sentTo = [emailSent ? parentUser.id : null, studentEmailSent ? studentUser.id : null].filter(
      (id): id is number => id !== null,
    );
    await userRepository.markEmailSent(sentTo);
    if (plainPassword && !emailSent) {
      logger.warn(`Student ${student.st_registration_no} saved but parent credentials email was not sent`);
    }
    if (!studentEmailSent) {
      logger.warn(`Student ${student.st_registration_no} saved but student credentials email was not sent`);
    }

    return {
      student: toStudentResponse(student, parent, currentClass),
      parent: {
        parent_id: parent.parent_id,
        is_new_parent: !!plainPassword,
        id: parentUser.id,
        user_id: parentUser.user_id,
        role_id: parentUser.role_id,
        status: parentUser.status,
        email_sent: emailSent,
        // Only returned when a new login was created and the email failed, so staff can pass it on manually.
        ...(plainPassword && !emailSent ? { temporary_password: plainPassword } : {}),
      },
      student_login: {
        id: studentUser.id,
        user_id: studentUser.user_id,
        role_id: studentUser.role_id,
        status: studentUser.status,
        email_sent: studentEmailSent,
        // Only returned when the email failed, so staff can pass it on manually.
        ...(studentEmailSent ? {} : { temporary_password: credentials.student.plainPassword }),
      },
    };
  },

  async createStudentAndParent(
    input: SaveStudentInput,
    headers: SchoolHeaders,
    credentials: LoginCredentials,
    roleIds: LoginRoleIds,
    actor: AuthTokenPayload,
    t: Transaction,
  ): Promise<{
    student: MstStudent;
    parent: MstParent;
    parentUser: MstUser;
    /** Set only when a new parent login was created. */
    plainPassword: string | null;
    studentUser: MstUser;
    currentClass: PlacementView;
  }> {
    // Row lock: concurrent saves for the same school wait here, so each gets its own numbers
    // and two saves for the same family can't both create a parent.
    const school = await schoolRepository.findByIdForUpdate(headers.school_id, t);
    if (!school || school.school_code !== headers.school_code) {
      throw ApiError.badRequest('Validation failed', [
        { field: 'headers.school_code', message: 'school_id and school_code do not match any school' },
      ]);
    }
    if (await studentRepository.existsByAadhaar(school.school_id, school.school_code, input.st_addhar_no, t)) {
      throw duplicateStudentError();
    }

    // Father's or mother's Aadhaar already in mst_parent: link to that family, don't save the parent again.
    let parent = await findExistingParent(school.school_id, input, t);
    let parentUser: MstUser | null;
    let plainPassword: string | null = null;
    if (parent) {
      parentUser = await userRepository.findById(parent.user_id, t);
      if (!parentUser) throw ApiError.internal(`Login of parent ${parent.parent_id} is missing`);
    } else {
      const creds = credentials.parent ?? (await newCredentials());
      const prefix = `${school.school_code}PA`;
      const userSequence = (await userRepository.maxUserIdSequence(prefix, t)) + 1;
      parentUser = await userRepository.create(
        {
          user_id: formatParentUserId(school.school_code, userSequence),
          password: creds.passwordHash,
          name: input.father_name,
          emailid: input.email_id,
          isemailsent: false,
          ischangepassword: false,
          school_id: school.school_id,
          role_id: roleIds.parent,
          status: 'Active',
        },
        t,
      );
      parent = await parentRepository.create(
        { school_id: school.school_id, user_id: parentUser.id, ...toParentColumns(input) } as Parameters<
          typeof parentRepository.create
        >[0],
        t,
      );
      plainPassword = creds.plainPassword;
    }

    // Current year, class / section, room in the section and the roll number (under the school lock).
    const placement = await studentClassService.preparePlacement(school.school_id, input.class_id, input.section_id, t);

    const prefix = `${school.school_code}ST`;
    const sequence = (await studentRepository.maxRegistrationSequence(school.school_id, prefix, t)) + 1;
    const registrationNo = formatRegistrationNo(school.school_code, sequence);

    const { class_id: classId, section_id: sectionId, ...rest } = input;
    const studentFields = Object.fromEntries(Object.entries(rest).filter(([key]) => !isParentField(key))) as Omit<
      SaveStudentInput,
      ParentField | 'class_id' | 'section_id'
    >;
    const student = await studentRepository.create(
      {
        school_id: school.school_id,
        school_code: school.school_code,
        st_registration_no: registrationNo,
        ...studentFields,
        parent_id: parent.parent_id,
        join_class_id: classId,
        // preparePlacement uses the current year, so this is the student's current class.
        current_class_id: classId,
        current_section_id: sectionId ?? null,
        st_addhar_path: null,
        st_photo_path: null,
        status: 'Active',
        created_by: actor.id,
        updated_by: actor.id,
      },
      t,
    );

    // Student login: user_id = registration number. Its email is the parent's (students have none of their own).
    const studentUser = await userRepository.create(
      {
        user_id: registrationNo,
        password: credentials.student.passwordHash,
        name: input.first_name,
        emailid: parent.emailid,
        isemailsent: false,
        ischangepassword: false,
        school_id: school.school_id,
        role_id: roleIds.student,
        status: 'Active',
      },
      t,
    );

    const currentClass = await studentClassService.createPlacement(placement, student, actor.id, t);

    return { student, parent, parentUser, plainPassword, studentUser, currentClass };
  },

  /**
   * The student's Aadhaar copy and / or photo, uploaded after login by:
   *  - a parent: only for their own children (mst_student.parent_id -> mst_parent.user_id = the login)
   *  - a student: only for themselves (login user_id = st_registration_no, same school)
   *  - superAdmin: any student
   * A sent file replaces the stored one (the old file is deleted after the change is saved).
   */
  async uploadStudentDocuments(studentId: number, files: Partial<StudentFiles>, actor: AuthTokenPayload) {
    if (!files.st_addhar && !files.st_photo) {
      throw ApiError.badRequest('Validation failed', [
        { field: 'files', message: 'Send st_addhar and / or st_photo' },
      ]);
    }
    const student = await studentRepository.findById(studentId);
    const parent = student ? await parentRepository.findById(student.parent_id) : null;
    // Students the user may not touch are reported as not found, so ids of other families aren't revealed.
    if (!student || !parent || !(await isOwnStudent(actor, student, parent))) {
      throw ApiError.notFound(`Student ${studentId} not found`);
    }

    const saveFile = (file: StudentFile, folder: string) =>
      fileStorage.save({ buffer: file.buffer, folder, extension: file.extension, contentType: file.contentType });
    const saved: StoredFile[] = [];
    let updated: MstStudent;
    let replacedKeys: string[];
    try {
      const aadhaarFile = files.st_addhar ? await saveFile(files.st_addhar, 'student-aadhaar') : undefined;
      if (aadhaarFile) saved.push(aadhaarFile);
      const photoFile = files.st_photo ? await saveFile(files.st_photo, 'student-photos') : undefined;
      if (photoFile) saved.push(photoFile);

      ({ updated, replacedKeys } = await sequelize.transaction(async (t) => {
        // Row lock, so two uploads for the same student can't interleave.
        const row = await studentRepository.findById(studentId, t);
        if (!row) throw ApiError.notFound(`Student ${studentId} not found`);
        const old = { aadhaar: row.st_addhar_path, photo: row.st_photo_path };
        await row.update(
          {
            ...(aadhaarFile ? { st_addhar_path: aadhaarFile.key } : {}),
            ...(photoFile ? { st_photo_path: photoFile.key } : {}),
            updated_by: actor.id,
          },
          { transaction: t },
        );
        return {
          updated: row,
          replacedKeys: [aadhaarFile ? old.aadhaar : null, photoFile ? old.photo : null].filter(
            (key): key is string => !!key,
          ),
        };
      }));
    } catch (error) {
      await Promise.all(saved.map((f) => fileStorage.delete(f.key).catch(() => undefined)));
      throw error;
    }

    // Only after the change is committed: the old files are no longer referenced.
    await Promise.all(
      replacedKeys.map((key) =>
        fileStorage.delete(key).catch((err) => logger.warn(`Could not delete replaced file ${key}`, (err as Error).message)),
      ),
    );

    return {
      student: { ...toStudentResponse(updated, parent), updated_by: updated.updated_by, updated_on: updated.updated_on },
      uploaded: [...(files.st_addhar ? ['st_addhar'] : []), ...(files.st_photo ? ['st_photo'] : [])],
    };
  },
};
