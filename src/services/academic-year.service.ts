import { Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize, MstAcademicYear } from '../models';
import { academicYearRepository } from '../repositories/academic-year.repository';
import { schoolRepository } from '../repositories/school.repository';
import { studentClassRepository } from '../repositories/student-class.repository';
// Used only inside functions (class-teacher.service also imports this file).
import { classTeacherService } from './class-teacher.service';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import {
  CreateAcademicYearInput,
  UpdateAcademicYearInput,
  yearDateIssues,
} from '../validators/academic-year.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { assertSchoolAccess } from './school-access.service';

const FORBIDDEN = 'You can only manage academic years of your own school';

export const toAcademicYear = (y: MstAcademicYear) => ({
  academic_year_id: y.academic_year_id,
  school_id: y.school_id,
  year_name: y.year_name,
  start_date: y.start_date,
  end_date: y.end_date,
  is_current: !!y.is_current,
  status: y.status,
  created_on: y.created_on,
  modified_on: y.modified_on,
  created_at: y.created_at,
  modified_at: y.modified_at,
});

/**
 * Default school year containing `date`: April to March (e.g. 2026-12-01 -> "2026-27", 2026-04-01 .. 2027-03-31).
 * Used for new schools and by `npm run migrate`; the school can change the dates later.
 */
export const defaultAcademicYear = (date = todayInIndia()) => {
  const [y, m] = date.split('-').map(Number);
  const startYear = m >= 4 ? y : y - 1;
  return {
    year_name: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    start_date: `${startYear}-04-01`,
    end_date: `${startYear + 1}-03-31`,
  };
};

// ------------------------------------------------- current-year cache (reads)

/**
 * The current year of each school, cached for reads (class lists, student lists). Writes always read the
 * database inside their transaction. Cleared on every change in this process; another server process picks up a
 * change within CACHE_MS.
 */
const CACHE_MS = 60_000;
const currentCache = new Map<number, { year: MstAcademicYear | null; at: number }>();
const clearCache = (schoolId: number) => currentCache.delete(schoolId);

const noCurrentYearError = () =>
  ApiError.conflict('This school has no current academic year. Create one with POST /createAcademicYear', [
    { field: 'academic_year_id', message: 'No current academic year' },
  ]);

/** `field` names the request field that held the id, e.g. "to_academic_year_id". */
const yearNotFound = (id: number, field = 'academic_year_id') =>
  ApiError.notFound(`Academic year ${id} (${field}) not found in this school`);

const duplicateNameError = (name: string) =>
  ApiError.conflict('Academic year already exists', [
    { field: 'year_name', message: `Academic year "${name}" already exists in this school` },
  ]);

const overlapError = (other: MstAcademicYear[]) =>
  ApiError.conflict('Dates overlap another academic year', [
    {
      field: 'start_date',
      message: `Overlaps ${other.map((o) => `${o.year_name} (${o.start_date} to ${o.end_date})`).join(', ')}`,
    },
  ]);

export const academicYearService = {
  /** Current year of the school (cached), null if none. For reads only. */
  async getCurrentCached(schoolId: number): Promise<MstAcademicYear | null> {
    const hit = currentCache.get(schoolId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.year;
    const year = await academicYearRepository.findCurrent(schoolId);
    currentCache.set(schoolId, { year, at: Date.now() });
    return year;
  },

  /**
   * The given year of the school, or its current year when no id is given. Throws 404 / 409.
   * With a transaction it reads the database (no cache).
   */
  async resolve(schoolId: number, academicYearId: number | undefined, t?: Transaction, field = 'academic_year_id') {
    if (academicYearId !== undefined) {
      const year = await academicYearRepository.findInSchool(academicYearId, schoolId, t);
      if (!year) throw yearNotFound(academicYearId, field);
      return year;
    }
    const current = t ? await academicYearRepository.findCurrent(schoolId, t) : await academicYearService.getCurrentCached(schoolId);
    if (!current) throw noCurrentYearError();
    return current;
  },

  /** Creates the default current year of a new school (called inside the school registration transaction). */
  createDefaultForSchool(schoolId: number, actorId: number, t: Transaction) {
    clearCache(schoolId);
    return academicYearRepository.create({ school_id: schoolId, ...defaultAcademicYear(), is_current: true, created_at: actorId }, t);
  },

  async createAcademicYear(input: CreateAcademicYearInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    try {
      const year = await sequelize.transaction(async (t) => {
        // Row lock on the school: serialises year changes (name / overlap checks, the single current year).
        await schoolRepository.findByIdForUpdate(school.school_id, t);
        if (await academicYearRepository.findNamed(school.school_id, input.year_name, undefined, t)) {
          throw duplicateNameError(input.year_name);
        }
        const overlap = await academicYearRepository.findOverlapping(school.school_id, input.start_date, input.end_date, undefined, t);
        if (overlap.length > 0) throw overlapError(overlap);

        // The school's first year becomes current even when is_current isn't sent.
        const makeCurrent = input.is_current || !(await academicYearRepository.findCurrent(school.school_id, t));
        const created = await academicYearRepository.create(
          {
            school_id: school.school_id,
            year_name: input.year_name,
            start_date: input.start_date,
            end_date: input.end_date,
            is_current: false,
            created_at: actor.id,
          },
          t,
        );
        if (makeCurrent) {
          await academicYearRepository.setCurrent(school.school_id, created.academic_year_id, actor.id, t);
          await studentClassRepository.syncCurrent(school.school_id, null, t);
          await created.reload({ transaction: t });
        }
        return created;
      });
      return toAcademicYear(year);
    } catch (error) {
      if (error instanceof UniqueConstraintError) throw duplicateNameError(input.year_name);
      throw error;
    } finally {
      clearCache(school.school_id);
    }
  },

  async getAcademicYears(headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    return (await academicYearRepository.list(school.school_id)).map(toAcademicYear);
  },

  /** Changes the name and / or dates; the dates are checked together with the stored ones. */
  async updateAcademicYear(id: number, input: UpdateAcademicYearInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    try {
      return await sequelize.transaction(async (t) => {
        await schoolRepository.findByIdForUpdate(school.school_id, t);
        const year = await academicYearRepository.findInSchool(id, school.school_id, t);
        if (!year) throw yearNotFound(id);
        const merged = {
          year_name: input.year_name ?? year.year_name,
          start_date: input.start_date ?? year.start_date,
          end_date: input.end_date ?? year.end_date,
        };
        const changed = (Object.keys(merged) as Array<keyof typeof merged>).filter((k) => merged[k] !== year[k]);
        if (changed.length === 0) return { academic_year: toAcademicYear(year), changed_fields: [] as string[] };

        const issues = yearDateIssues(merged.start_date, merged.end_date);
        if (issues.length > 0) throw ApiError.badRequest('Validation failed', issues);
        if (merged.year_name !== year.year_name && (await academicYearRepository.findNamed(school.school_id, merged.year_name, id, t))) {
          throw duplicateNameError(merged.year_name);
        }
        const overlap = await academicYearRepository.findOverlapping(school.school_id, merged.start_date, merged.end_date, id, t);
        if (overlap.length > 0) throw overlapError(overlap);

        await year.update({ ...merged, modified_at: actor.id }, { transaction: t });
        return { academic_year: toAcademicYear(year), changed_fields: changed as string[] };
      });
    } catch (error) {
      if (error instanceof UniqueConstraintError) throw duplicateNameError(input.year_name ?? '');
      throw error;
    } finally {
      clearCache(school.school_id);
    }
  },

  /**
   * Makes the year the school's current one: new admissions, class lists and section moves use it from now on.
   * Every student's current class / section (mst_student) is refreshed from that year.
   */
  async setCurrentAcademicYear(id: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    try {
      return await sequelize.transaction(async (t) => {
        await schoolRepository.findByIdForUpdate(school.school_id, t);
        const year = await academicYearRepository.findInSchool(id, school.school_id, t);
        if (!year) throw yearNotFound(id);
        if (year.is_current) return { academic_year: toAcademicYear(year), changed: false };
        await academicYearRepository.setCurrent(school.school_id, id, actor.id, t);
        await studentClassRepository.syncCurrent(school.school_id, null, t);
        // teachers' roles follow the new year's class teachers
        await classTeacherService.syncSchool(school.school_id, t);
        await year.reload({ transaction: t });
        return { academic_year: toAcademicYear(year), changed: true };
      });
    } finally {
      clearCache(school.school_id);
    }
  },
};
