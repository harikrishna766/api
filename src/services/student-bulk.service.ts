/**
 * Excel bulk upload of students: POST /bulkUploadStudents.
 * Each row is saved exactly like POST /saveStudentDetails (same rules, same family matching, same logins).
 */
import { config as appConfig } from '../config/environment';
import { BULK_TEMPLATES } from '../constants/bulk-templates';
import { FieldError, formatZodError } from '../middlewares/validate.middleware';
import { ROLE_NAMES, sequelize, MstSchlClass, MstSchlClassSection } from '../models';
import { classRepository } from '../repositories/class.repository';
import { studentClassRepository } from '../repositories/student-class.repository';
import { parentRepository } from '../repositories/parent.repository';
import { studentRepository } from '../repositories/student.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import { readSheetRows } from '../utils/excel';
import { saveStudentSchema } from '../validators/student.validator';
import type { SaveStudentInput, SchoolHeaders } from '../validators/student.validator';
import { locationService } from './location.service';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { academicYearService } from './academic-year.service';
import { assertSchoolAccess } from './school-access.service';
import { classLabel } from './student-class.service';
import { LoginRoleIds, newCredentials, studentService } from './student.service';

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

interface SchoolClass {
  cls: MstSchlClass;
  /** Lower-cased section name -> section. Empty when the class has no sections. */
  sections: Map<string, MstSchlClassSection>;
}

/** The school's Active classes by lower-cased name, with their Active sections. */
const loadSchoolClasses = async (schoolId: number): Promise<Map<string, SchoolClass>> => {
  const [classes, sections] = await Promise.all([
    classRepository.listActiveClasses(schoolId),
    classRepository.listActiveSections(schoolId),
  ]);
  const byId = new Map(classes.map((cls) => [cls.class_id, { cls, sections: new Map<string, MstSchlClassSection>() }]));
  for (const section of sections) byId.get(section.class_id)?.sections.set(section.section_name.toLowerCase(), section);
  return new Map([...byId.values()].map((entry) => [entry.cls.class_name.toLowerCase(), entry]));
};

/**
 * class_name / section_name of a row -> class_id / section_id (what POST /saveStudentDetails takes).
 * Returns the errors instead when the names don't match the school's classes and sections.
 */
const resolveClassColumns = (
  values: Record<string, string>,
  rowNumber: number,
  classes: Map<string, SchoolClass>,
): { ids: { class_id?: string; section_id?: string }; section: MstSchlClassSection | null; cls: MstSchlClass | null; errors: FieldError[] } => {
  const field = (name: string) => `row ${rowNumber}.${name}`;
  const className = values.class_name;
  if (!className) return { ids: {}, section: null, cls: null, errors: [] }; // reported by the schema as class_id
  const entry = classes.get(className.toLowerCase());
  if (!entry) {
    const names = [...classes.values()].map((c) => c.cls.class_name).join(', ') || 'none yet: create them with POST /createClasses';
    return { ids: {}, section: null, cls: null, errors: [{ field: field('class_name'), message: `Class "${className}" not found in this school (classes: ${names})` }] };
  }
  const sectionName = values.section_name;
  if (entry.sections.size === 0) {
    if (sectionName) {
      return { ids: {}, section: null, cls: entry.cls, errors: [{ field: field('section_name'), message: `Class ${entry.cls.class_name} has no sections: leave section_name empty` }] };
    }
    return { ids: { class_id: String(entry.cls.class_id) }, section: null, cls: entry.cls, errors: [] };
  }
  const names = [...entry.sections.values()].map((x) => x.section_name).join(', ');
  const section = sectionName ? entry.sections.get(sectionName.toLowerCase()) : undefined;
  if (!section) {
    return {
      ids: {},
      section: null,
      cls: entry.cls,
      errors: [
        {
          field: field('section_name'),
          message: sectionName
            ? `Section "${sectionName}" not found in class ${entry.cls.class_name} (sections: ${names})`
            : `section_name is required: class ${entry.cls.class_name} has sections ${names}`,
        },
      ],
    };
  }
  return { ids: { class_id: String(entry.cls.class_id), section_id: String(section.section_id) }, section, cls: entry.cls, errors: [] };
};

interface ValidRow {
  rowNumber: number;
  data: SaveStudentInput;
}

interface SavedLogin {
  id: number;
  userId: string;
  plainPassword: string;
  kind: 'parent' | 'student';
  to: string;
  parentName: string;
  studentName: string;
}

/**
 * Sends the login emails after the response has gone out (an upload can create hundreds of logins).
 * Never throws: failures are logged and the login keeps isemailsent = 0 (staff can use POST /resendLoginDetails).
 */
const sendLoginEmailsInBackground = (logins: SavedLogin[], schoolName: string, uploadedBy: string): void => {
  void (async () => {
    const results = await Promise.all(
      logins.map(async (login) => {
        const mail = {
          to: login.to,
          parentName: login.parentName,
          studentName: login.studentName,
          schoolName,
          userId: login.userId,
          password: login.plainPassword,
        };
        // Own connection pool, so these never hold up interactive emails (single save, resend).
        const sent =
          login.kind === 'parent'
            ? await mailService.sendParentCredentials(mail, 'background')
            : await mailService.sendStudentCredentials(mail, 'background');
        return { id: login.id, userId: login.userId, sent };
      }),
    );
    const sentIds = results.filter((r) => r.sent).map((r) => r.id);
    const failed = results.filter((r) => !r.sent).map((r) => r.userId);
    await userRepository.markEmailSent(sentIds);
    logger.info(`Bulk upload by ${uploadedBy}: ${sentIds.length} login email(s) sent, ${failed.length} failed`);
    if (failed.length > 0) {
      logger.warn(`Login emails not sent (use POST /resendLoginDetails): ${failed.join(', ')}`);
    }
  })().catch((error) => logger.error('Background login emails failed', (error as Error).message));
};

export const studentBulkService = {
  /**
   * All or nothing. Every row is checked first (field rules, Aadhaar repeated in the file, students that already
   * exist, state / district / city); if any row fails nothing is saved and every error is returned with its row.
   * Then all rows are saved in one transaction with the single-save logic, in file order, so siblings in the
   * same file share one parent. Login emails are sent after the response.
   */
  async bulkUploadStudents(file: Buffer, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, 'You can only access students of your own school');
    const template = BULK_TEMPLATES.student;
    const rows = await readSheetRows(file, {
      required: template.columns.filter((c) => c.required).map((c) => c.name),
      optional: template.columns.filter((c) => !c.required).map((c) => c.name),
      sheetName: template.sheetName,
      maxRows: appConfig.upload.maxStudentBulkRows,
    });

    // The students are placed in the school's current year: it must exist before anything else is checked.
    const [year, classes] = await Promise.all([
      academicYearService.resolve(school.school_id, undefined),
      loadSchoolClasses(school.school_id),
    ]);

    // 1. class_name / section_name -> ids, then the field rules row by row (the same schema as POST /saveStudentDetails).
    const errors: FieldError[] = [];
    const valid: ValidRow[] = [];
    const rowsPerSection = new Map<number, { cls: MstSchlClass; section: MstSchlClassSection; rows: number[] }>();
    for (const row of rows) {
      const { ids, cls, section, errors: classErrors } = resolveClassColumns(row.values, row.rowNumber, classes);
      errors.push(...classErrors);
      const { class_name: _className, section_name: _sectionName, ...values } = row.values;
      const result = saveStudentSchema.safeParse({ ...values, ...ids });
      const schemaErrors = result.success
        ? []
        : formatZodError(result.error, `row ${row.rowNumber}`).map((e) => ({
            ...e,
            // The file has class_name, not class_id.
            field: e.field.replace(/\.class_id$/, '.class_name'),
            message: e.message.replace(/^class_id is required$/, 'class_name is required'),
          }));
      // A wrong class name already explains the missing class_id.
      errors.push(...(classErrors.length > 0 ? schemaErrors.filter((e) => !e.field.endsWith('.class_name')) : schemaErrors));
      if (result.success && classErrors.length === 0) {
        valid.push({ rowNumber: row.rowNumber, data: result.data });
        if (cls && section) {
          const entry = rowsPerSection.get(section.section_id) ?? { cls, section, rows: [] };
          entry.rows.push(row.rowNumber);
          rowsPerSection.set(section.section_id, entry);
        }
      }
    }

    // Room in each section (max_strength): rows past the free places are reported.
    await Promise.all(
      [...rowsPerSection.values()].map(async ({ cls, section, rows: sectionRows }) => {
        if (section.max_strength === null) return;
        const count = await studentClassRepository.countStudyingInSection(year.academic_year_id, section.section_id);
        const free = Math.max(0, section.max_strength - count);
        for (const rowNumber of sectionRows.slice(free)) {
          errors.push({
            field: `row ${rowNumber}.section_name`,
            message: `Section ${classLabel(cls, section)} is full: ${free} of ${section.max_strength} places were free for ${sectionRows.length} students`,
          });
        }
      }),
    );

    // 2. The same student Aadhaar twice in the file.
    const firstRowOf = new Map<string, number>();
    for (const { rowNumber, data } of valid) {
      const first = firstRowOf.get(data.st_addhar_no);
      if (first === undefined) firstRowOf.set(data.st_addhar_no, rowNumber);
      else {
        errors.push({
          field: `row ${rowNumber}.st_addhar_no`,
          message: `st_addhar_no is repeated: already used in row ${first} of this file`,
        });
      }
    }

    // 3. Students already in the school, and state / district / city (each combination checked once).
    const [existing, locationErrors] = await Promise.all([
      studentRepository.existingAadhaars(
        school.school_id,
        school.school_code,
        valid.map((v) => v.data.st_addhar_no),
      ),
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
    for (const { rowNumber, data } of valid) {
      if (existing.has(data.st_addhar_no)) {
        errors.push({
          field: `row ${rowNumber}.st_addhar_no`,
          message: 'A student with this Aadhaar number already exists in this school',
        });
      }
      for (const issue of locationErrors.get(`${data.state_id}:${data.district_id}:${data.city_id}`) ?? []) {
        errors.push({ field: `row ${rowNumber}.${issue.field}`, message: issue.message });
      }
    }
    if (errors.length > 0) throw ApiError.badRequest('Validation failed', sortByRow(errors));

    // 4. Passwords, hashed up front on the worker pool (in parallel, outside the transaction).
    //    A parent login is needed for the first row of each family that isn't in the school yet.
    const roleIds: LoginRoleIds = {
      parent: await roleService.getRoleIdByName(ROLE_NAMES.PARENT),
      student: await roleService.getRoleIdByName(ROLE_NAMES.STUDENT),
    };
    const seenFamily = new Set<string>();
    const needsParentLogin = await Promise.all(
      valid.map(async ({ data }) => {
        const keys = [`F${data.father_addhar_no}`, `M${data.mother_addhar_no}`];
        const inFile = keys.some((k) => seenFamily.has(k));
        keys.forEach((k) => seenFamily.add(k));
        if (inFile) return false;
        const inSchool = await parentRepository.findByParentAadhaar(
          school.school_id,
          data.father_addhar_no,
          data.mother_addhar_no,
        );
        return inSchool.length === 0;
      }),
    );
    const credentials = await Promise.all(
      valid.map(async (_row, i) => ({
        parent: needsParentLogin[i] ? await newCredentials() : null,
        student: await newCredentials(),
      })),
    );

    // 5. Save every row in one transaction, in file order. A row that fails (e.g. father's Aadhaar belongs to one
    //    family and mother's to another) rolls back the whole file and is reported with its row number.
    const saved = await sequelize.transaction(async (t) => {
      const out = [];
      for (const [i, row] of valid.entries()) {
        try {
          out.push({
            rowNumber: row.rowNumber,
            ...(await studentService.createStudentAndParent(row.data, headers, credentials[i], roleIds, actor, t)),
            studentPassword: credentials[i].student.plainPassword,
          });
        } catch (error) {
          if (error instanceof ApiError) throw forRow(row.rowNumber, error);
          throw error;
        }
      }
      return out;
    });

    // 6. Emails after the response.
    const logins: SavedLogin[] = saved.flatMap((r) => {
      const common = { to: r.parent.emailid, parentName: r.parent.father_name, studentName: r.student.first_name };
      return [
        ...(r.plainPassword
          ? [{ ...common, id: r.parentUser.id, userId: r.parentUser.user_id, plainPassword: r.plainPassword, kind: 'parent' as const }]
          : []),
        { ...common, id: r.studentUser.id, userId: r.studentUser.user_id, plainPassword: r.studentPassword, kind: 'student' as const },
      ];
    });
    sendLoginEmailsInBackground(logins, school.school_name, actor.user_id);

    return {
      inserted_count: saved.length,
      new_parent_logins: saved.filter((r) => r.plainPassword).length,
      student_logins: saved.length,
      emails: 'Login details are being emailed in the background. Check isemailsent, or use POST /resendLoginDetails.',
      students: saved.map((r) => ({
        row: r.rowNumber,
        id: r.student.id,
        st_registration_no: r.student.st_registration_no,
        first_name: r.student.first_name,
        current_class: r.currentClass.display,
        roll_no: r.currentClass.roll_no,
        parent_id: r.parent.parent_id,
        parent_user_id: r.parentUser.user_id,
        is_new_parent: !!r.plainPassword,
        student_user_id: r.studentUser.user_id,
      })),
    };
  },
};
