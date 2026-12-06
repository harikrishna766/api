/**
 * Students in classes and sections, per school year (trn_student_class), section moves with reasons
 * (trn_student_section_change), roll numbers and end-of-year promotion.
 *
 * Every write locks the school row first (the same lock student saves take), so roll numbers, section capacity and
 * "one class per student per year" can't race, and locks are always taken in the same order (no deadlocks).
 */
import { Transaction } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstSchlClass,
  MstSchlClassSection,
  MstStudent,
  TrnStudentClass,
  TrnStudentSectionChange,
} from '../models';
import type { MstStudentStatus, StudentClassStatus, TrnStudentClassCreationAttributes } from '../models';
import { classRepository } from '../repositories/class.repository';
import { parentRepository } from '../repositories/parent.repository';
import { schoolRepository } from '../repositories/school.repository';
import { ClassSlot, studentClassRepository } from '../repositories/student-class.repository';
import { studentRepository } from '../repositories/student.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import { FieldError } from '../middlewares/validate.middleware';
import type {
  AssignStudentsClassInput,
  ChangeStudentSectionInput,
  ClassStudentsQuery,
  GenerateRollNumbersInput,
  PromoteStudentsInput,
  SectionChangesQuery,
  StudentHistoryQuery,
  UpdateRollNoInput,
} from '../validators/student-class.validator';
import { MAX_ROLL_NO } from '../validators/student-class.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { cancelFutureDues, syncStudentDues } from './fee-core';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import { isFamilyLogin, isOwnStudent, syncLoginsWithStatus } from './student-access.service';

const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) =>
  assertSchoolAccessFor(headers, actor, 'You can only manage students of your own school');

type NamedClass = Pick<MstSchlClass, 'class_id' | 'class_name'>;
type NamedSection = Pick<MstSchlClassSection, 'section_id' | 'section_name'>;
type NamedYear = Pick<MstAcademicYear, 'academic_year_id' | 'year_name'>;

/** "5-A", or "5" for a class without sections. */
export const classLabel = (cls: NamedClass, section: NamedSection | null | undefined): string =>
  section ? `${cls.class_name}-${section.section_name}` : cls.class_name;

/** "5-A-12" / "5-12" / "5-A" (no roll number yet). */
const rollLabel = (cls: NamedClass, section: NamedSection | null | undefined, rollNo: number | null): string =>
  rollNo === null ? classLabel(cls, section) : `${classLabel(cls, section)}-${rollNo}`;

/** API shape of a student's class in a year (the `current_class` of student responses). */
export const toPlacementView = (
  row: Pick<TrnStudentClass, 'roll_no' | 'status'>,
  year: NamedYear,
  cls: NamedClass,
  section: NamedSection | null | undefined,
) => ({
  academic_year_id: year.academic_year_id,
  year_name: year.year_name,
  class_id: cls.class_id,
  class_name: cls.class_name,
  section_id: section?.section_id ?? null,
  section_name: section?.section_name ?? null,
  roll_no: row.roll_no,
  /** e.g. "5-A-12" */
  display: rollLabel(cls, section, row.roll_no),
  status: row.status,
});
export type PlacementView = ReturnType<typeof toPlacementView>;

const yearView = (y: MstAcademicYear) => ({
  academic_year_id: y.academic_year_id,
  year_name: y.year_name,
  start_date: y.start_date,
  end_date: y.end_date,
  is_current: !!y.is_current,
});
const classView = (c: NamedClass) => ({ class_id: c.class_id, class_name: c.class_name });
const sectionView = (s: NamedSection | null | undefined) =>
  s ? { section_id: s.section_id, section_name: s.section_name } : null;

const invalid = (field: string, message: string) => ApiError.badRequest('Validation failed', [{ field, message }]);

/** Where students can be placed: an Active class of the school and, when the class has sections, one of them. */
interface Target {
  cls: MstSchlClass;
  section: MstSchlClassSection | null;
}

/**
 * Checks the class / section pair. Section rules: required when the class has Active sections, must belong to the
 * class, and must be empty when the class has no sections. `fields` names the request fields in errors.
 */
const resolveTarget = async (
  schoolId: number,
  classId: number,
  sectionId: number | undefined,
  t?: Transaction,
  fields = { class: 'class_id', section: 'section_id' },
): Promise<Target> => {
  const cls = await classRepository.findActiveClass(classId, schoolId, t);
  if (!cls) throw invalid(fields.class, `Class ${classId} is not an active class of this school`);
  if (sectionId !== undefined) {
    const section = await classRepository.findActiveSection(sectionId, schoolId, t);
    if (!section || section.class_id !== cls.class_id) {
      throw invalid(fields.section, `Section ${sectionId} is not an active section of class ${cls.class_name}`);
    }
    return { cls, section };
  }
  const sections = await classRepository.listSectionsOfClass(cls.class_id, t);
  if (sections.length > 0) {
    throw invalid(
      fields.section,
      `${fields.section} is required: class ${cls.class_name} has sections ${sections.map((s) => s.section_name).join(', ')}`,
    );
  }
  return { cls, section: null };
};

const slotOf = (schoolId: number, year: MstAcademicYear, target: Target): ClassSlot => ({
  schoolId,
  academicYearId: year.academic_year_id,
  classId: target.cls.class_id,
  sectionId: target.section?.section_id ?? null,
});

/** 409 when `adding` more students would take the section past max_strength. */
const assertRoom = async (
  target: Target,
  year: MstAcademicYear,
  adding: number,
  t?: Transaction,
  field = 'section_id',
): Promise<void> => {
  const max = target.section?.max_strength;
  if (!target.section || max === null || max === undefined || adding <= 0) return;
  const count = await studentClassRepository.countStudyingInSection(year.academic_year_id, target.section.section_id, t);
  if (count + adding > max) {
    throw ApiError.conflict(`Section ${classLabel(target.cls, target.section)} is full`, [
      {
        field,
        message: `Section ${classLabel(target.cls, target.section)} has ${count} of ${max} students; ${adding} more do not fit`,
      },
    ]);
  }
};

const assertRollRange = (last: number) => {
  if (last > MAX_ROLL_NO) {
    throw ApiError.conflict(`Roll numbers would go past ${MAX_ROLL_NO}. Renumber the section with POST /generateRollNumbers`);
  }
};

/** Prepared before the student row exists (inside the save transaction). */
export interface PreparedPlacement {
  year: MstAcademicYear;
  target: Target;
  rollNo: number;
}

const ROLL_SORTS: Record<GenerateRollNumbersInput['order'], (a: MstStudent, b: MstStudent) => number> = (() => {
  const byName = (a: MstStudent, b: MstStudent) =>
    a.first_name.localeCompare(b.first_name, 'en', { sensitivity: 'base' }) ||
    a.st_dob.localeCompare(b.st_dob) ||
    a.id - b.id;
  const genderRank: Record<string, number> = { Female: 0, Male: 1, Other: 2 };
  return {
    alphabetical: byName,
    admission_date: (a, b) => a.admission_date.localeCompare(b.admission_date) || a.id - b.id,
    gender_then_alphabetical: (a, b) => (genderRank[a.gender] ?? 3) - (genderRank[b.gender] ?? 3) || byName(a, b),
  };
})();

export const studentClassService = {
  // --------------------------------------------- used by student save / update

  /**
   * Quick check before a save (no locks): the school has a current year, the class / section pair is valid and
   * the section has room. Re-checked under lock by preparePlacement.
   */
  async checkPlacement(schoolId: number, classId: number, sectionId: number | undefined): Promise<void> {
    const year = await academicYearService.resolve(schoolId, undefined);
    const target = await resolveTarget(schoolId, classId, sectionId);
    await assertRoom(target, year, 1);
  },

  /** Inside the save transaction (school row already locked): current year, class / section, room, next roll number. */
  async preparePlacement(
    schoolId: number,
    classId: number,
    sectionId: number | undefined,
    t: Transaction,
  ): Promise<PreparedPlacement> {
    const year = await academicYearService.resolve(schoolId, undefined, t);
    const target = await resolveTarget(schoolId, classId, sectionId, t);
    await assertRoom(target, year, 1, t);
    const rollNo = (await studentClassRepository.maxRoll(slotOf(schoolId, year, target), t)) + 1;
    assertRollRange(rollNo);
    return { year, target, rollNo };
  },

  /** Creates the student's row for the prepared year / class / section. */
  async createPlacement(prepared: PreparedPlacement, student: MstStudent, actorId: number, t: Transaction) {
    const row = await studentClassRepository.create(
      {
        school_id: student.school_id,
        student_id: student.id,
        academic_year_id: prepared.year.academic_year_id,
        class_id: prepared.target.cls.class_id,
        section_id: prepared.target.section?.section_id ?? null,
        roll_no: prepared.rollNo,
        status: 'Studying',
        created_by: actorId,
        updated_by: actorId,
      },
      t,
    );
    // Fee dues from the class's fee structure for the year (nothing happens if it has none yet).
    await syncStudentDues(student.school_id, student.id, prepared.year.academic_year_id, actorId, t, todayInIndia());
    return toPlacementView(row, prepared.year, prepared.target.cls, prepared.target.section);
  },

  /**
   * The student's status changed (updateStudentDetails): in the current year Inactive marks them Left (their
   * roll number stays reserved), Active brings a Left student back to Studying.
   */
  async onStudentStatusChange(student: MstStudent, status: MstStudentStatus, actorId: number, t: Transaction) {
    const year = await academicYearService.resolve(student.school_id, undefined, t).catch(() => null);
    if (!year) return;
    const row = await studentClassRepository.findByStudentYear(student.id, year.academic_year_id, t);
    if (!row) return;
    if (status === 'Inactive' && row.status === 'Studying') {
      await row.update({ status: 'Left', updated_by: actorId }, { transaction: t });
      await cancelFutureDues(student.id, year.academic_year_id, todayInIndia(), actorId, t);
    } else if (status === 'Active' && row.status === 'Left') {
      await row.update({ status: 'Studying', updated_by: actorId }, { transaction: t });
      await syncStudentDues(student.school_id, student.id, year.academic_year_id, actorId, t, todayInIndia());
    }
  },

  /** Current-year class of each student (for student lists), keyed by student id. */
  async currentPlacements(schoolId: number, students: MstStudent[]): Promise<Map<number, PlacementView>> {
    const result = new Map<number, PlacementView>();
    const placed = students.filter((s) => s.current_class_id !== null && s.currentClass);
    if (placed.length === 0) return result;
    const year = await academicYearService.getCurrentCached(schoolId);
    if (!year) return result;
    const rows = await studentClassRepository.findByStudentsYear(placed.map((s) => s.id), year.academic_year_id);
    for (const student of placed) {
      const row = rows.get(student.id);
      if (row && student.currentClass) {
        result.set(student.id, toPlacementView(row, year, student.currentClass, student.currentSection ?? null));
      }
    }
    return result;
  },

  // --------------------------------------------------------------- placement

  /**
   * Places students in a class / section for a year (default: current). All or nothing.
   *  - no class that year: placed, with the next roll numbers
   *  - already in this class without a section, and a section is given: put in the section (new roll number)
   *  - already exactly there: left as is
   *  - in another class / section: error, unless `correct_existing` (a data correction: moved here, new roll number)
   */
  async assignStudentsClass(input: AssignStudentsClassInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const target = await resolveTarget(school.school_id, input.class_id, input.section_id, t);
      const students = await studentRepository.findManyInSchool(input.student_ids, school.school_id, school.school_code, t);
      const existing = await studentClassRepository.findByStudentsYear(input.student_ids, year.academic_year_id, t);

      const errors: FieldError[] = [];
      const toCreate: MstStudent[] = [];
      const toSection: TrnStudentClass[] = [];
      const unchanged: MstStudent[] = [];
      input.student_ids.forEach((id, i) => {
        const field = `student_ids.${i}`;
        const student = students.get(id);
        if (!student) return errors.push({ field, message: `Student ${id} not found in this school` });
        if (student.status !== 'Active') return errors.push({ field, message: `Student ${id} is Inactive` });
        const row = existing.get(id);
        if (!row) return toCreate.push(student);
        if (row.status !== 'Studying') {
          return errors.push({ field, message: `Student ${id} has status ${row.status} in ${year.year_name}` });
        }
        const sameClass = row.class_id === target.cls.class_id;
        if (sameClass && row.section_id === (target.section?.section_id ?? null)) return unchanged.push(student);
        if ((sameClass && row.section_id === null && target.section) || input.correct_existing) return toSection.push(row);
        return errors.push({
          field,
          message: `Student ${id} is already in another ${sameClass ? 'section' : 'class'} in ${year.year_name}: use ${
            sameClass ? '/changeStudentSection' : '"correct_existing": true'
          } to move them`,
        });
      });
      if (errors.length > 0) throw ApiError.badRequest('Validation failed', errors);

      const adding = toCreate.length + toSection.length;
      await assertRoom(target, year, adding, t);
      let roll = await studentClassRepository.maxRoll(slotOf(school.school_id, year, target), t);
      assertRollRange(roll + adding);

      // Roll numbers in the order the ids were sent.
      const placedRolls = new Map<number, number>();
      const rows: TrnStudentClassCreationAttributes[] = toCreate.map((student) => {
        roll += 1;
        placedRolls.set(student.id, roll);
        return {
          school_id: school.school_id,
          student_id: student.id,
          academic_year_id: year.academic_year_id,
          class_id: target.cls.class_id,
          section_id: target.section?.section_id ?? null,
          roll_no: roll,
          status: 'Studying',
          created_by: actor.id,
          updated_by: actor.id,
        };
      });
      await studentClassRepository.bulkCreate(rows, t);
      for (const row of toSection) {
        roll += 1;
        placedRolls.set(row.student_id, roll);
        await row.update(
          { class_id: target.cls.class_id, section_id: target.section?.section_id ?? null, roll_no: roll, updated_by: actor.id },
          { transaction: t },
        );
      }
      // Students saved before classes were linked get the class they were first placed in as their joining class.
      const noJoinClass = toCreate.filter((s) => s.join_class_id === null);
      if (noJoinClass.length > 0) {
        await MstStudent.update(
          { join_class_id: target.cls.class_id },
          { where: { id: noJoinClass.map((s) => s.id) }, transaction: t },
        );
      }
      await studentClassRepository.syncCurrent(school.school_id, [...placedRolls.keys()], t);
      for (const studentId of placedRolls.keys()) {
        await syncStudentDues(school.school_id, studentId, year.academic_year_id, actor.id, t, todayInIndia());
      }

      const view = (student: MstStudent, rollNo: number | null) => ({
        student_id: student.id,
        st_registration_no: student.st_registration_no,
        first_name: student.first_name,
        roll_no: rollNo,
        display: rollLabel(target.cls, target.section, rollNo),
      });
      return {
        academic_year: yearView(year),
        class: classView(target.cls),
        section: sectionView(target.section),
        placed: toCreate.map((s) => view(s, placedRolls.get(s.id) ?? null)),
        section_assigned: toSection.map((r) => view(students.get(r.student_id) as MstStudent, placedRolls.get(r.student_id) ?? null)),
        already_there: unchanged.map((s) => view(s, existing.get(s.id)?.roll_no ?? null)),
      };
    });
  },

  /**
   * Moves a student to another section of the same class in the current year, with a reason. The student gets the
   * next roll number of the new section; the old number stays unused. The move is logged in trn_student_section_change.
   */
  async changeStudentSection(studentId: number, input: ChangeStudentSectionInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, undefined, t);
      const student = await studentRepository.findInSchool(studentId, school.school_id, school.school_code, t);
      if (!student) throw ApiError.notFound(`Student ${studentId} not found in this school`);
      const row = await studentClassRepository.findByStudentYear(student.id, year.academic_year_id, t);
      if (!row) {
        throw ApiError.conflict(`Student ${studentId} has no class in ${year.year_name}: place them with /assignStudentsClass`);
      }
      if (row.status !== 'Studying') {
        throw ApiError.conflict(`Student ${studentId} has status ${row.status} in ${year.year_name}`);
      }
      if (row.section_id === null) {
        throw ApiError.conflict(`Student ${studentId} has no section yet: put them in one with /assignStudentsClass`);
      }
      if (row.section_id === input.to_section_id) {
        throw invalid('to_section_id', `Student ${studentId} is already in this section`);
      }
      const target = await resolveTarget(school.school_id, row.class_id, input.to_section_id, t, {
        class: 'class_id',
        section: 'to_section_id',
      });

      const effectiveDate = input.effective_date ?? todayInIndia();
      if (effectiveDate > todayInIndia()) throw invalid('effective_date', 'effective_date cannot be in the future');
      if (effectiveDate < year.start_date || effectiveDate > year.end_date) {
        throw invalid('effective_date', `effective_date must be within ${year.year_name} (${year.start_date} to ${year.end_date})`);
      }
      await assertRoom(target, year, 1, t, 'to_section_id');

      const fromSection = await MstSchlClassSection.findByPk(row.section_id, { attributes: ['section_id', 'section_name'], transaction: t });
      const from = { section_id: row.section_id, roll_no: row.roll_no };
      const toRoll = (await studentClassRepository.maxRoll(slotOf(school.school_id, year, target), t)) + 1;
      assertRollRange(toRoll);
      await row.update({ section_id: target.section?.section_id ?? null, roll_no: toRoll, updated_by: actor.id }, { transaction: t });
      const change = await studentClassRepository.createSectionChange(
        {
          school_id: school.school_id,
          student_id: student.id,
          academic_year_id: year.academic_year_id,
          student_class_id: row.id,
          class_id: row.class_id,
          from_section_id: from.section_id,
          to_section_id: input.to_section_id,
          from_roll_no: from.roll_no,
          to_roll_no: toRoll,
          reason_code: input.reason_code,
          remarks: input.remarks ?? null,
          effective_date: effectiveDate,
          changed_by: actor.id,
          changed_on: new Date(),
        },
        t,
      );
      await studentClassRepository.syncCurrent(school.school_id, [student.id], t);

      return {
        change_id: change.change_id,
        student: { id: student.id, st_registration_no: student.st_registration_no, first_name: student.first_name },
        academic_year: yearView(year),
        class: classView(target.cls),
        from: { ...sectionView(fromSection), roll_no: from.roll_no, display: rollLabel(target.cls, fromSection, from.roll_no) },
        to: { ...sectionView(target.section), roll_no: toRoll, display: rollLabel(target.cls, target.section, toRoll) },
        reason_code: change.reason_code,
        remarks: change.remarks,
        effective_date: change.effective_date,
        changed_by: change.changed_by,
        changed_on: change.changed_on,
      };
    });
  },

  // ------------------------------------------------------------------ reading

  /** Section list (or whole class) for a year in roll-number order. */
  async getClassStudents(query: ClassStudentsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const cls = await classRepository.findActiveClass(query.class_id, school.school_id);
    if (!cls) throw ApiError.notFound(`Class ${query.class_id} not found in this school`);
    let section: MstSchlClassSection | null = null;
    if (query.section_id !== undefined) {
      section = await classRepository.findActiveSection(query.section_id, school.school_id);
      if (!section || section.class_id !== cls.class_id) {
        throw ApiError.notFound(`Section ${query.section_id} not found in class ${cls.class_name}`);
      }
    }
    const rows = await studentClassRepository.listClass({
      schoolId: school.school_id,
      academicYearId: year.academic_year_id,
      classId: cls.class_id,
      sectionId: query.section_id,
      status: query.status,
    });
    return {
      academic_year: yearView(year),
      class: classView(cls),
      section: sectionView(section),
      total_students: rows.length,
      students: rows.map((row) => ({
        student_id: row.student_id,
        st_registration_no: row.student?.st_registration_no,
        first_name: row.student?.first_name,
        gender: row.student?.gender,
        section_id: row.section_id,
        section_name: row.section?.section_name ?? null,
        roll_no: row.roll_no,
        display: rollLabel(cls, row.section, row.roll_no),
        status: row.status,
        student_status: row.student?.status,
      })),
    };
  },

  /**
   * A student's classes by year and section moves. Staff of the school; a parent for their own children; a student
   * for themselves.
   */
  async getStudentClassHistory(studentId: number, query: StudentHistoryQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccessFor(headers, actor, 'You can only access students of your own school');
    const student = await studentRepository.findInSchool(studentId, school.school_id, school.school_code);
    if (!student) throw ApiError.notFound(`Student ${studentId} not found`);
    if (await isFamilyLogin(actor)) {
      const parent = await parentRepository.findById(student.parent_id);
      if (!parent || !(await isOwnStudent(actor, student, parent))) throw ApiError.notFound(`Student ${studentId} not found`);
    }
    const [placements, changes] = await Promise.all([
      studentClassRepository.historyOfStudent(student.id),
      studentClassRepository.sectionChangesOfStudent(student.id, query.academic_year_id),
    ]);
    return {
      student: { id: student.id, st_registration_no: student.st_registration_no, first_name: student.first_name },
      classes: placements
        .filter((p) => query.academic_year_id === undefined || p.academic_year_id === query.academic_year_id)
        .filter((p) => p.academicYear && p.class)
        .map((p) => toPlacementView(p, p.academicYear as MstAcademicYear, p.class as MstSchlClass, p.section)),
      section_changes: changes.map(toSectionChangeView),
    };
  },

  /** One page of the school's section moves in a year (default: current), newest first. */
  async getSectionChanges(query: SectionChangesQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const { rows, count } = await studentClassRepository.sectionChangesPage({
      schoolId: school.school_id,
      academicYearId: year.academic_year_id,
      classId: query.class_id,
      reasonCode: query.reason_code,
      page: query.page,
      limit: query.limit,
    });
    return {
      academic_year: yearView(year),
      section_changes: rows.map((c) => ({
        ...toSectionChangeView(c),
        student: c.student ? { id: c.student.id, st_registration_no: c.student.st_registration_no, first_name: c.student.first_name } : null,
      })),
      pagination: { page: query.page, limit: query.limit, total_records: count, total_pages: Math.ceil(count / query.limit) },
    };
  },

  // ------------------------------------------------------------- roll numbers

  /**
   * Numbers one section (or a class without sections) for a year.
   *  - fill_missing: Studying students without a number get the next numbers, in `order`; others keep theirs.
   *  - renumber_all: Studying students are numbered 1..n in `order`; students who left lose their number.
   */
  async generateRollNumbers(input: GenerateRollNumbersInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const target = await resolveTarget(school.school_id, input.class_id, input.section_id, t);
      const rows = await studentClassRepository.listSlotForRolls(slotOf(school.school_id, year, target), t);
      const sort = (a: TrnStudentClass, b: TrnStudentClass) => ROLL_SORTS[input.order](a.student as MstStudent, b.student as MstStudent);
      const studying = rows.filter((r) => r.status === 'Studying');

      let changes: Array<{ row: TrnStudentClass; roll_no: number | null }>;
      if (input.mode === 'renumber_all') {
        const numbered = [...studying].sort(sort).map((row, i) => ({ row, roll_no: i + 1 }));
        const cleared = rows.filter((r) => r.status !== 'Studying' && r.roll_no !== null).map((row) => ({ row, roll_no: null }));
        changes = [...numbered, ...cleared];
      } else {
        let next = Math.max(0, ...rows.map((r) => r.roll_no ?? 0));
        changes = studying
          .filter((r) => r.roll_no === null)
          .sort(sort)
          .map((row) => ({ row, roll_no: (next += 1) }));
      }
      assertRollRange(Math.max(0, ...changes.map((c) => c.roll_no ?? 0)));
      const changed = changes.filter((c) => c.row.roll_no !== c.roll_no);
      await studentClassRepository.setRolls(
        changed.map((c) => ({ id: c.row.id, roll_no: c.roll_no })),
        actor.id,
        t,
      );

      return {
        academic_year: yearView(year),
        class: classView(target.cls),
        section: sectionView(target.section),
        mode: input.mode,
        order: input.order,
        changed_count: changed.length,
        students: changes
          .sort((a, b) => (a.roll_no ?? Infinity) - (b.roll_no ?? Infinity))
          .map((c) => ({
            student_id: c.row.student_id,
            st_registration_no: c.row.student?.st_registration_no,
            first_name: c.row.student?.first_name,
            status: c.row.status,
            old_roll_no: c.row.roll_no,
            new_roll_no: c.roll_no,
            display: rollLabel(target.cls, target.section, c.roll_no),
          })),
      };
    });
  },

  /** Sets one student's roll number; when another student has it, `swap: true` swaps the two numbers. */
  async updateRollNo(studentId: number, input: UpdateRollNoInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const student = await studentRepository.findInSchool(studentId, school.school_id, school.school_code, t);
      if (!student) throw ApiError.notFound(`Student ${studentId} not found in this school`);
      const row = await studentClassRepository.findByStudentYear(student.id, year.academic_year_id, t);
      if (!row) throw ApiError.conflict(`Student ${studentId} has no class in ${year.year_name}`);
      if (row.status !== 'Studying') throw ApiError.conflict(`Student ${studentId} has status ${row.status} in ${year.year_name}`);
      const cls = await MstSchlClass.findByPk(row.class_id, { transaction: t });
      const section = row.section_id ? await MstSchlClassSection.findByPk(row.section_id, { transaction: t }) : null;
      const label = (n: number | null) => rollLabel(cls as MstSchlClass, section, n);
      const old = row.roll_no;
      if (old === input.roll_no) {
        return { student_id: student.id, roll_no: old, display: label(old), changed: false, swapped_with: null };
      }

      const slot: ClassSlot = {
        schoolId: school.school_id,
        academicYearId: year.academic_year_id,
        classId: row.class_id,
        sectionId: row.section_id,
      };
      const holder = await studentClassRepository.findByRoll(slot, input.roll_no, t);
      if (holder && !input.swap) {
        throw ApiError.conflict(`Roll number ${input.roll_no} is already used`, [
          {
            field: 'roll_no',
            message: `Roll number ${input.roll_no} belongs to ${holder.student?.first_name} (${holder.student?.st_registration_no}). Send "swap": true to swap the two numbers`,
          },
        ]);
      }
      if (holder && old === null) throw invalid('swap', `Student ${studentId} has no roll number to swap`);
      await studentClassRepository.setRolls(
        [{ id: row.id, roll_no: input.roll_no }, ...(holder ? [{ id: holder.id, roll_no: old }] : [])],
        actor.id,
        t,
      );
      return {
        student_id: student.id,
        old_roll_no: old,
        roll_no: input.roll_no,
        display: label(input.roll_no),
        changed: true,
        swapped_with: holder
          ? {
              student_id: holder.student_id,
              first_name: holder.student?.first_name,
              old_roll_no: input.roll_no,
              roll_no: old,
            }
          : null,
      };
    });
  },

  // ---------------------------------------------------------------- promotion

  /**
   * End of year for one class (or one section). Every Studying student of the class in the from-year is:
   *  - promoted (default): next class (class_order) or `to_class_id`, in `to_section_id` or the section with the
   *    same name (5-A -> 6-A)
   *  - detained: the same class and section name again
   *  - left: leaves the school (student and logins become Inactive)
   * Old rows become Promoted / Detained / Left; new rows start without roll numbers (POST /generateRollNumbers).
   */
  async promoteStudents(input: PromoteStudentsInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const fromYear = await academicYearService.resolve(school.school_id, input.from_academic_year_id, t, 'from_academic_year_id');
      const toYear = await academicYearService.resolve(school.school_id, input.to_academic_year_id, t, 'to_academic_year_id');
      if (toYear.start_date <= fromYear.start_date) {
        throw invalid('to_academic_year_id', `${toYear.year_name} must come after ${fromYear.year_name}`);
      }
      const cls = await classRepository.findActiveClass(input.class_id, school.school_id, t);
      if (!cls) throw invalid('class_id', `Class ${input.class_id} is not an active class of this school`);
      if (input.section_id !== undefined) {
        const section = await classRepository.findActiveSection(input.section_id, school.school_id, t);
        if (!section || section.class_id !== cls.class_id) {
          throw invalid('section_id', `Section ${input.section_id} is not an active section of class ${cls.class_name}`);
        }
      }

      const rows = await studentClassRepository.listStudying(school.school_id, fromYear.academic_year_id, cls.class_id, input.section_id, t);
      if (rows.length === 0) {
        throw ApiError.notFound(`No students are studying in this class / section in ${fromYear.year_name}`);
      }
      const byStudent = new Map(rows.map((r) => [r.student_id, r]));
      const errors: FieldError[] = [];
      for (const [field, ids] of [['detained_student_ids', input.detained_student_ids], ['left_student_ids', input.left_student_ids]] as const) {
        ids.forEach((id, i) => {
          if (!byStudent.has(id)) {
            errors.push({ field: `${field}.${i}`, message: `Student ${id} is not studying in this class / section in ${fromYear.year_name}` });
          }
        });
      }
      if (errors.length > 0) throw ApiError.badRequest('Validation failed', errors);

      const detained = new Set(input.detained_student_ids);
      const left = new Set(input.left_student_ids);
      const promotedRows = rows.filter((r) => !detained.has(r.student_id) && !left.has(r.student_id));

      // Class the promoted students go to.
      let toClass: MstSchlClass | null = null;
      if (promotedRows.length > 0) {
        if (input.to_class_id !== undefined) {
          toClass = await classRepository.findActiveClass(input.to_class_id, school.school_id, t);
          if (!toClass) throw invalid('to_class_id', `Class ${input.to_class_id} is not an active class of this school`);
          if (toClass.class_id === cls.class_id) {
            throw invalid('to_class_id', 'to_class_id is the same class: list the students in detained_student_ids instead');
          }
        } else {
          toClass = cls.class_order === null ? null : await classRepository.findNextClass(school.school_id, cls.class_order, t);
          if (!toClass) {
            throw invalid(
              'to_class_id',
              `Class ${cls.class_name} has no next class: send to_class_id, or list the students in left_student_ids`,
            );
          }
        }
      }
      let explicitSection: MstSchlClassSection | null = null;
      if (input.to_section_id !== undefined && toClass) {
        explicitSection = await classRepository.findActiveSection(input.to_section_id, school.school_id, t);
        if (!explicitSection || explicitSection.class_id !== toClass.class_id) {
          throw invalid('to_section_id', `Section ${input.to_section_id} is not an active section of class ${toClass.class_name}`);
        }
      }

      // Section in the new year: explicit, else same name as now; required when the class has sections.
      const sectionsOf = new Map<number, MstSchlClassSection[]>();
      const sectionsFor = async (classId: number) => {
        if (!sectionsOf.has(classId)) sectionsOf.set(classId, await classRepository.listSectionsOfClass(classId, t));
        return sectionsOf.get(classId) as MstSchlClassSection[];
      };
      type Plan = { row: TrnStudentClass; result: 'promoted' | 'detained' | 'left'; cls: MstSchlClass | null; section: MstSchlClassSection | null };
      const plans: Plan[] = [];
      for (const row of rows) {
        const result = left.has(row.student_id) ? 'left' : detained.has(row.student_id) ? 'detained' : 'promoted';
        if (result === 'left') {
          plans.push({ row, result, cls: null, section: null });
          continue;
        }
        const targetClass = result === 'promoted' ? (toClass as MstSchlClass) : cls;
        const sections = await sectionsFor(targetClass.class_id);
        let section: MstSchlClassSection | null = null;
        if (result === 'promoted' && explicitSection) section = explicitSection;
        else if (sections.length > 0) {
          const name = row.section?.section_name?.toLowerCase();
          section = sections.find((s) => s.section_name.toLowerCase() === name) ?? null;
          if (!section) {
            errors.push({
              field: result === 'promoted' ? 'to_section_id' : `detained_student_ids`,
              message: `Student ${row.student_id}: class ${targetClass.class_name} has no section ${
                row.section?.section_name ?? '(none)'
              }; send to_section_id or create the section`,
            });
          }
        }
        plans.push({ row, result, cls: targetClass, section });
      }

      const moving = plans.filter((p) => p.result !== 'left');
      const alreadyThere = await studentClassRepository.findByStudentsYear(moving.map((p) => p.row.student_id), toYear.academic_year_id, t);
      for (const p of moving) {
        if (alreadyThere.has(p.row.student_id)) {
          errors.push({ field: 'students', message: `Student ${p.row.student_id} already has a class in ${toYear.year_name}` });
        }
      }
      if (errors.length > 0) throw ApiError.badRequest('Validation failed', errors);

      // Room in each target section of the new year.
      const perSection = new Map<number, { target: Target; adding: number }>();
      for (const p of moving) {
        if (!p.section || !p.cls) continue;
        const entry = perSection.get(p.section.section_id) ?? { target: { cls: p.cls, section: p.section }, adding: 0 };
        entry.adding += 1;
        perSection.set(p.section.section_id, entry);
      }
      for (const { target, adding } of perSection.values()) await assertRoom(target, toYear, adding, t, 'to_section_id');

      await studentClassRepository.bulkCreate(
        moving.map((p) => ({
          school_id: school.school_id,
          student_id: p.row.student_id,
          academic_year_id: toYear.academic_year_id,
          class_id: (p.cls as MstSchlClass).class_id,
          section_id: p.section?.section_id ?? null,
          roll_no: null,
          status: 'Studying',
          created_by: actor.id,
          updated_by: actor.id,
        })),
        t,
      );
      const statusOf: Record<Plan['result'], StudentClassStatus> = { promoted: 'Promoted', detained: 'Detained', left: 'Left' };
      for (const status of ['promoted', 'detained', 'left'] as const) {
        const ids = plans.filter((p) => p.result === status).map((p) => p.row.id);
        if (ids.length > 0) {
          await TrnStudentClass.update({ status: statusOf[status], updated_by: actor.id }, { where: { id: ids }, transaction: t });
        }
      }

      // Students who left: the student record and the logins become Inactive.
      const leftStudents = await studentRepository.findManyInSchool([...left], school.school_id, school.school_code, t);
      for (const student of leftStudents.values()) {
        if (student.status === 'Inactive') continue;
        await student.update({ status: 'Inactive', updated_by: actor.id }, { transaction: t });
        const parent = await parentRepository.findById(student.parent_id, t);
        if (parent) await syncLoginsWithStatus(student, parent, 'Inactive', t);
      }
      await studentClassRepository.syncCurrent(school.school_id, rows.map((r) => r.student_id), t);
      // Fees: the new year's dues for students moving on; students who left lose dues not yet due.
      for (const p of moving) await syncStudentDues(school.school_id, p.row.student_id, toYear.academic_year_id, actor.id, t, todayInIndia());
      for (const id of left) await cancelFutureDues(id, fromYear.academic_year_id, todayInIndia(), actor.id, t);

      const students = await studentRepository.findManyInSchool(rows.map((r) => r.student_id), school.school_id, school.school_code, t);
      const count = (r: Plan['result']) => plans.filter((p) => p.result === r).length;
      return {
        from_academic_year: yearView(fromYear),
        to_academic_year: yearView(toYear),
        class: classView(cls),
        promoted_to_class: toClass ? classView(toClass) : null,
        promoted_count: count('promoted'),
        detained_count: count('detained'),
        left_count: count('left'),
        next_step: `Roll numbers for ${toYear.year_name} are empty: number each section with POST /generateRollNumbers`,
        students: plans.map((p) => ({
          student_id: p.row.student_id,
          st_registration_no: students.get(p.row.student_id)?.st_registration_no,
          first_name: students.get(p.row.student_id)?.first_name,
          result: p.result,
          from: classLabel(cls, p.row.section),
          to: p.cls ? classLabel(p.cls, p.section) : null,
        })),
      };
    });
  },
};

const toSectionChangeView = (c: TrnStudentSectionChange) => ({
  change_id: c.change_id,
  academic_year_id: c.academic_year_id,
  year_name: c.academicYear?.year_name ?? null,
  class_id: c.class_id,
  class_name: c.class?.class_name ?? null,
  from_section_id: c.from_section_id,
  from_section_name: c.fromSection?.section_name ?? null,
  from_roll_no: c.from_roll_no,
  to_section_id: c.to_section_id,
  to_section_name: c.toSection?.section_name ?? null,
  to_roll_no: c.to_roll_no,
  reason_code: c.reason_code,
  remarks: c.remarks,
  effective_date: c.effective_date,
  changed_by: c.changed_by,
  changed_on: c.changed_on,
});
