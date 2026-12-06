/**
 * Create / list / update for the per-school master tables. The three tables differ only in their columns,
 * so one service is built per table from a small config (see `departmentService` etc. at the bottom).
 */
import { Model, UniqueConstraintError } from 'sequelize';
import type { z } from 'zod';
import { config as appConfig } from '../config/environment';
import { BULK_TEMPLATES, BulkTemplate } from '../constants/bulk-templates';
import { formatZodError, FieldError } from '../middlewares/validate.middleware';
import { MstDepartment, MstSchoolSubject, MstTeacherRole } from '../models';
import { createMasterRepository, MasterModel } from '../repositories/master.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import { readSheetRows } from '../utils/excel';
import {
  saveDepartmentSchema,
  saveSubjectSchema,
  saveTeacherRoleSchema,
  type MasterInput,
  type MasterListQuery,
} from '../validators/master.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { assertSchoolAccess } from './school-access.service';

interface UniqueField {
  /** Column that must be unique within a school. */
  field: string;
  /** Name of its unique index, to recognise a duplicate caught by the database. */
  index: string;
  /** "name", "code": used in the error message. */
  label: string;
}

export interface MasterConfig {
  model: MasterModel;
  idField: string;
  /** "Department": used in messages. */
  entity: string;
  /** "departments": used in messages and as the list key in responses. */
  plural: string;
  uniqueFields: readonly UniqueField[];
  searchFields: readonly string[];
  /** Validates one row of a bulk upload (the same rules as create). */
  saveSchema: z.ZodType<MasterInput>;
  /** Excel layout of the bulk upload. */
  template: BulkTemplate;
}

const toResponse = (row: Model) => row.get({ plain: true }) as Record<string, unknown>;

const uniqueIndexHit = (error: unknown, index: string): boolean => {
  if (!(error instanceof UniqueConstraintError)) return false;
  const original = (error as UniqueConstraintError & { original?: { message?: string } }).original;
  return (original?.message ?? '').includes(index) || JSON.stringify(error.fields ?? {}).includes(index);
};

/** "row 10.x" after "row 9.x": errors listed in file order. */
const sortByRow = (errors: FieldError[]) =>
  [...errors].sort((a, b) => Number(/\d+/.exec(a.field)?.[0] ?? 0) - Number(/\d+/.exec(b.field)?.[0] ?? 0));

export const createMasterService = (config: MasterConfig) => {
  const repo = createMasterRepository(config.model, config.idField);
  const entityLower = config.entity.toLowerCase();

  const clashMessage = (u: UniqueField, value: unknown, existingStatus?: unknown) =>
    `A ${entityLower} with ${u.label} "${String(value)}" already exists in this school` +
    (existingStatus === 'I' ? ' (inactive: update its status to A to use it again)' : '');

  const duplicateError = (clashes: Array<{ field: string; message: string }>) =>
    ApiError.conflict(`${config.entity} already exists`, clashes);

  /** Throws 409 listing every unique field whose value is already used in this school (by another row). */
  const assertNoDuplicates = async (schoolId: number, values: MasterInput, exceptId?: number) => {
    const clashes: Array<{ field: string; message: string }> = [];
    for (const u of config.uniqueFields) {
      const value = values[u.field];
      if (value === undefined) continue;
      const existing = await repo.findByField(schoolId, u.field, value, exceptId);
      if (existing) clashes.push({ field: u.field, message: clashMessage(u, value, existing.get('status')) });
    }
    if (clashes.length > 0) throw duplicateError(clashes);
  };

  /** A duplicate that slipped past the check (two requests at once) is rejected by the unique index. */
  const rethrowDuplicate = (error: unknown, values: MasterInput): never => {
    const hit = config.uniqueFields.filter((u) => uniqueIndexHit(error, u.index));
    if (hit.length > 0) {
      throw duplicateError(hit.map((u) => ({ field: u.field, message: clashMessage(u, values[u.field]) })));
    }
    throw error;
  };

  return {
    async create(input: MasterInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
      const school = await assertSchoolAccess(headers, actor, `You can only access ${entityLower}s of your own school`);
      await assertNoDuplicates(school.school_id, input);
      try {
        const row = await repo.create({
          ...input,
          school_id: school.school_id,
          status: 'A',
          created_by: actor.id,
          updated_by: actor.id,
        });
        // Re-read so DB-filled columns (created_on / modified_on) come back as real values.
        return toResponse(await row.reload());
      } catch (error) {
        return rethrowDuplicate(error, input);
      }
    },

    async list(query: MasterListQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
      const school = await assertSchoolAccess(headers, actor, `You can only access ${entityLower}s of your own school`);
      const { rows, count } = await repo.findPageBySchool(
        { schoolId: school.school_id, page: query.page, limit: query.limit, search: query.search, status: query.status },
        config.searchFields,
      );
      return {
        [config.plural]: rows.map(toResponse),
        pagination: {
          page: query.page,
          limit: query.limit,
          total_records: count,
          total_pages: Math.ceil(count / query.limit),
        },
      };
    },

    /**
     * Excel bulk create. All or nothing: every row is checked first (field rules, repeats inside the file,
     * records that already exist in the school) and if any row fails, nothing is saved and all errors are returned,
     * each naming its Excel row ("row 4.department_name").
     */
    async bulkCreate(file: Buffer, headers: SchoolHeaders, actor: AuthTokenPayload) {
      const school = await assertSchoolAccess(headers, actor, `You can only access ${entityLower}s of your own school`);
      const { columns, sheetName } = config.template;
      const rows = await readSheetRows(file, {
        required: columns.filter((c) => c.required).map((c) => c.name),
        optional: columns.filter((c) => !c.required).map((c) => c.name),
        sheetName,
        maxRows: appConfig.upload.maxBulkRows,
      });

      // 1. Field rules, row by row.
      const errors: FieldError[] = [];
      const valid: Array<{ rowNumber: number; data: MasterInput }> = [];
      for (const row of rows) {
        const result = config.saveSchema.safeParse(row.values);
        if (result.success) valid.push({ rowNumber: row.rowNumber, data: result.data });
        else errors.push(...formatZodError(result.error, `row ${row.rowNumber}`));
      }

      // 2. The same name / code twice in the file.
      for (const u of config.uniqueFields) {
        const firstSeen = new Map<string, number>();
        for (const { rowNumber, data } of valid) {
          const key = String(data[u.field]).toLowerCase();
          const first = firstSeen.get(key);
          if (first === undefined) firstSeen.set(key, rowNumber);
          else {
            errors.push({
              field: `row ${rowNumber}.${u.field}`,
              message: `${u.label} "${String(data[u.field])}" is repeated: already used in row ${first} of this file`,
            });
          }
        }
      }
      if (errors.length > 0) {
        throw ApiError.badRequest('Validation failed', sortByRow(errors));
      }

      // 3. Already in this school.
      const clashes: FieldError[] = [];
      for (const u of config.uniqueFields) {
        const existing = await repo.findByFieldValues(
          school.school_id,
          u.field,
          valid.map((v) => String(v.data[u.field])),
        );
        const statusByValue = new Map(existing.map((r) => [String(r.get(u.field)).toLowerCase(), r.get('status')]));
        for (const { rowNumber, data } of valid) {
          const key = String(data[u.field]).toLowerCase();
          if (statusByValue.has(key)) {
            clashes.push({ field: `row ${rowNumber}.${u.field}`, message: clashMessage(u, data[u.field], statusByValue.get(key)) });
          }
        }
      }
      if (clashes.length > 0) throw duplicateError(sortByRow(clashes));

      // 4. Save all in one transaction.
      try {
        await repo.bulkCreate(
          valid.map(({ data }) => ({
            ...data,
            school_id: school.school_id,
            status: 'A',
            created_by: actor.id,
            updated_by: actor.id,
          })),
        );
      } catch (error) {
        if (error instanceof UniqueConstraintError) {
          throw duplicateError([
            {
              field: 'file',
              message: `Some of these ${entityLower}s were saved by another request just now. Nothing was saved from this file: upload it again to see which rows clash`,
            },
          ]);
        }
        throw error;
      }

      // Re-read so ids and DB-filled columns come back as stored.
      const key = config.uniqueFields[0].field;
      const saved = await repo.findByFieldValues(school.school_id, key, valid.map((v) => String(v.data[key])));
      return { inserted_count: saved.length, [config.plural]: saved.map(toResponse) };
    },

    /** Partial update: only fields sent (and different from what is stored) change. */
    async update(id: number, input: MasterInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
      const school = await assertSchoolAccess(headers, actor, `You can only access ${entityLower}s of your own school`);
      const row = await repo.findInSchool(id, school.school_id);
      if (!row) throw ApiError.notFound(`${config.entity} ${id} not found in this school`);

      const changes = Object.fromEntries(
        Object.entries(input).filter(([key, value]) => value !== undefined && value !== row.get(key)),
      ) as MasterInput;
      if (Object.keys(changes).length === 0) {
        return { record: toResponse(row), changed_fields: [] as string[] };
      }

      await assertNoDuplicates(school.school_id, changes, id);
      try {
        await row.update({ ...changes, updated_by: actor.id });
        await row.reload();
      } catch (error) {
        rethrowDuplicate(error, changes);
      }
      return { record: toResponse(row), changed_fields: Object.keys(changes) };
    },
  };
};

export type MasterService = ReturnType<typeof createMasterService>;

export const departmentService = createMasterService({
  model: MstDepartment,
  idField: 'department_id',
  entity: 'Department',
  plural: 'departments',
  uniqueFields: [{ field: 'department_name', index: 'uq_mst_departments_school_name', label: 'name' }],
  searchFields: ['department_name'],
  saveSchema: saveDepartmentSchema,
  template: BULK_TEMPLATES.department,
});

export const teacherRoleService = createMasterService({
  model: MstTeacherRole,
  idField: 'teacher_role_id',
  entity: 'Teacher role',
  plural: 'teacher_roles',
  uniqueFields: [{ field: 'teacher_role_name', index: 'uq_mst_teacher_roles_school_name', label: 'name' }],
  searchFields: ['teacher_role_name'],
  saveSchema: saveTeacherRoleSchema,
  template: BULK_TEMPLATES.teacherRole,
});

export const subjectService = createMasterService({
  model: MstSchoolSubject,
  idField: 'subject_id',
  entity: 'Subject',
  plural: 'subjects',
  uniqueFields: [
    { field: 'subject_name', index: 'uq_mst_school_subjects_school_name', label: 'name' },
    { field: 'subject_code', index: 'uq_mst_school_subjects_school_code', label: 'code' },
  ],
  searchFields: ['subject_name', 'subject_code'],
  saveSchema: saveSubjectSchema,
  template: BULK_TEMPLATES.subject,
});
