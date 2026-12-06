/**
 * Class timetables: the grid of a section (day x period -> subject, teacher, room), saving it with every rule checked,
 * Draft -> Published, copying, the change log, teacher timetables, free teachers, the parent / student view and PDFs.
 *
 * Rules on save:
 *  - the period must be a Period slot of the schedule the class follows that day
 *  - the subject must be one of the class's subjects for the year
 *  - a teacher must be active and mapped to that class (section, or all sections) and subject in staff details
 *  - no teacher in two places at overlapping times on the same day (any class, any schedule)
 * After publishing, every cell change is logged (who, when, old -> new, reason).
 */
import { existsSync } from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { Op, Transaction } from 'sequelize';
import { config } from '../config/environment';
import {
  sequelize,
  MstAcademicYear,
  MstBellSchedule,
  MstBellSlot,
  MstClassSubject,
  MstSchlClass,
  MstSchlClassSection,
  MstSchool,
  MstSchoolSubject,
  MstStaff,
  MstStaffSubjectMapping,
  MstUser,
  TrnTimetable,
  TrnTimetableChange,
  TrnTimetableEntry,
} from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type {
  CopyTimetableInput,
  DownloadTimetableQuery,
  FreeTeachersQuery,
  MyChildTimetableQuery,
  SaveTimetableInput,
  TeacherTimetableQuery,
  TimetableQuery,
  TimetableRef,
  YearQuery,
} from '../validators/timetable.validator';
import { minutesOf } from '../validators/exam.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { childClass, resolveChild } from './exam-family.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import {
  cellText,
  ClassDay,
  classDays,
  clashMessage,
  dayName,
  entryInclude,
  entryView,
  findClashes,
  gridRows,
  hm,
  loadDayPlan,
  sectionLabel,
  staffName,
} from './timetable-core';

const access = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, 'You can only see timetables of your own school');
const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const lock = (schoolId: number, t: Transaction) => schoolRepository.findByIdForUpdate(schoolId, t);
const yearView = (y: { academic_year_id: number; year_name: string }) => ({ academic_year_id: y.academic_year_id, year_name: y.year_name });

/** ISO weekday of today in India: 1 = Monday ... 7 = Sunday. */
const todayDow = () => {
  const d = new Date(`${todayInIndia()}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

// ----------------------------------------------------------- class / section

interface Target {
  cls: MstSchlClass;
  section: MstSchlClassSection | null;
  label: string;
}

/** The class must be active; when it has sections a section of it is required, otherwise none may be sent. */
const resolveTarget = async (schoolId: number, classId: number, sectionId: number | null | undefined, t?: Transaction, prefix = ''): Promise<Target> => {
  const cls = await MstSchlClass.findOne({ where: { class_id: classId, school_id: schoolId, status: 'Active' }, transaction: t });
  if (!cls) throw invalid([{ field: `${prefix}class_id`, message: `Class ${classId} is not an active class of this school` }]);
  const sections = await MstSchlClassSection.findAll({ where: { class_id: classId, status: 'Active' }, order: [['section_name', 'ASC']], transaction: t });
  if (sections.length === 0) {
    if (sectionId) throw invalid([{ field: `${prefix}section_id`, message: `Class ${cls.class_name} has no sections` }]);
    return { cls, section: null, label: cls.class_name };
  }
  if (!sectionId) throw invalid([{ field: `${prefix}section_id`, message: `section_id is required: class ${cls.class_name} has sections ${sections.map((s) => `${s.section_id} (${s.section_name})`).join(', ')}` }]);
  const section = sections.find((s) => s.section_id === sectionId);
  if (!section) throw invalid([{ field: `${prefix}section_id`, message: `Section ${sectionId} is not an active section of class ${cls.class_name}` }]);
  return { cls, section, label: sectionLabel(cls, section) };
};

const findTimetable = (yearId: number, target: Pick<Target, 'cls' | 'section'>, t?: Transaction) =>
  TrnTimetable.findOne({ where: { academic_year_id: yearId, class_id: target.cls.class_id, section_id: target.section?.section_id ?? null }, transaction: t, ...(t ? { lock: t.LOCK.UPDATE } : {}) });

const timetableView = (tt: TrnTimetable | null) =>
  tt ? { timetable_id: tt.timetable_id, status: tt.status, published_on: tt.published_on, updated_on: tt.updated_on } : null;

/** Teachers mapped to a class (and section, or all sections), per subject. */
const mappedTeachers = async (schoolId: number, classId: number, sectionId: number | null, t?: Transaction) => {
  const rows = await MstStaffSubjectMapping.findAll({
    where: { school_id: schoolId, class_id: classId, ...(sectionId ? { section_id: { [Op.or]: [sectionId, null] } } : { section_id: null }) },
    include: [{ model: MstStaff, as: 'staff', attributes: ['staff_id', 'first_name', 'last_name', 'status'], where: { status: 'Active' }, required: true }],
    transaction: t,
  });
  const bySubject = new Map<number, Map<number, string>>();
  for (const r of rows) {
    if (!bySubject.has(r.subject_id)) bySubject.set(r.subject_id, new Map());
    bySubject.get(r.subject_id)!.set(r.staff_id, staffName((r as unknown as { staff?: MstStaff }).staff) ?? '');
  }
  return bySubject;
};

const classSubjects = (yearId: number, classId: number, t?: Transaction) =>
  MstClassSubject.findAll({
    where: { academic_year_id: yearId, class_id: classId },
    include: [{ model: MstSchoolSubject, as: 'subject', attributes: ['subject_id', 'subject_name', 'subject_code'] }],
    order: [['display_order', 'ASC']],
    transaction: t,
  });

/** The grid of one section: days with their slots, aligned rows and the filled cells. */
const gridOf = async (yearId: number, target: Target, tt: TrnTimetable | null, t?: Transaction) => {
  const plan = await loadDayPlan(yearId, t);
  const days = classDays(plan, target.cls.class_id);
  const entries = tt ? await TrnTimetableEntry.findAll({ where: { timetable_id: tt.timetable_id }, include: entryInclude, transaction: t }) : [];
  return { days, rows: gridRows(days), entries };
};

// ------------------------------------------------------------------ service

export const timetableService = {
  /** Every class / section of the year with its timetable status and how full it is. */
  async getTimetables(query: YearQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const [classes, timetables, subjects, plan] = await Promise.all([
      MstSchlClass.findAll({
        where: { school_id: school.school_id, status: 'Active' },
        include: [{ model: MstSchlClassSection, as: 'sections', required: false, where: { status: 'Active' } }],
        order: [['class_order', 'ASC'], ['class_id', 'ASC']],
      }),
      TrnTimetable.findAll({ where: { academic_year_id: year.academic_year_id }, include: [{ model: TrnTimetableEntry, as: 'entries', attributes: ['entry_id', 'staff_id', 'slot_id', 'day_of_week'] }] }),
      MstClassSubject.findAll({ where: { academic_year_id: year.academic_year_id }, attributes: ['class_id', 'periods_per_week'] }),
      loadDayPlan(year.academic_year_id),
    ]);
    const byKey = new Map(timetables.map((tt) => [`${tt.class_id}:${tt.section_id ?? 0}`, tt]));
    const planned = new Map<number, number>();
    for (const s of subjects) planned.set(s.class_id, (planned.get(s.class_id) ?? 0) + s.periods_per_week);
    const rows = [];
    for (const c of classes) {
      const days = classDays(plan, c.class_id);
      const periods = days.reduce((sum, d) => sum + d.slots.filter((s) => s.slot_type === 'Period').length, 0);
      const sections = ((c as unknown as { sections?: MstSchlClassSection[] }).sections ?? []).sort((a, b) => a.section_name.localeCompare(b.section_name));
      for (const section of sections.length ? sections : [null]) {
        const tt = byKey.get(`${c.class_id}:${section?.section_id ?? 0}`) ?? null;
        rows.push({
          class_id: c.class_id,
          class_name: c.class_name,
          section_id: section?.section_id ?? null,
          section_name: section?.section_name ?? null,
          label: sectionLabel(c, section),
          timetable: timetableView(tt),
          periods_in_week: periods,
          filled: tt?.entries?.length ?? 0,
          without_teacher: (tt?.entries ?? []).filter((e) => !e.staff_id).length,
          planned_per_week: planned.get(c.class_id) ?? 0,
        });
      }
    }
    return { academic_year: yearView(year), schedules_set_up: plan.schedules.size > 0, timetables: rows };
  },

  /** The grid of a section for staff: cells, weekly load per subject, teachers allowed per subject and warnings. */
  async getTimetable(query: TimetableQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const target = await resolveTarget(school.school_id, query.class_id, query.section_id);
    const tt = await findTimetable(year.academic_year_id, target);
    const [{ days, rows, entries }, subjects, teachers] = await Promise.all([
      gridOf(year.academic_year_id, target, tt),
      classSubjects(year.academic_year_id, target.cls.class_id),
      mappedTeachers(school.school_id, target.cls.class_id, target.section?.section_id ?? null),
    ]);
    const placed = new Map<number, number>();
    for (const e of entries) placed.set(e.subject_id, (placed.get(e.subject_id) ?? 0) + 1);

    const warnings: string[] = [];
    const visible = new Set(days.flatMap((d) => d.slots.filter((s) => s.slot_type === 'Period').map((s) => `${d.day_of_week}:${s.slot_id}`)));
    const hidden = entries.filter((e) => !visible.has(`${e.day_of_week}:${e.slot_id}`));
    if (hidden.length) warnings.push(`${hidden.length} period(s) are not on this class's timings any more (timings or working days changed): save the grid again to drop them`);
    for (const e of entries) {
      if (e.staff_id && !teachers.get(e.subject_id)?.has(e.staff_id)) {
        warnings.push(`${staffName(e.staff)} is no longer mapped to ${e.subject?.subject_name} for ${target.label} (${dayName(e.day_of_week)} ${e.slot?.label})`);
      }
    }
    const staffIds = [...new Set(entries.map((e) => e.staff_id).filter((x): x is number => !!x))];
    const mine = new Set(entries.map((e) => e.entry_id));
    for (const c of await findClashes(year.academic_year_id, staffIds)) if (mine.has(c.a.entry_id) || mine.has(c.b.entry_id)) warnings.push(clashMessage(c));

    return {
      academic_year: yearView(year),
      class: { class_id: target.cls.class_id, class_name: target.cls.class_name },
      section: target.section ? { section_id: target.section.section_id, section_name: target.section.section_name } : null,
      label: target.label,
      timetable: timetableView(tt),
      days,
      rows,
      entries: entries.map(entryView),
      load: subjects.map((s) => ({
        subject_id: s.subject_id,
        subject_name: s.subject?.subject_name ?? null,
        subject_code: s.subject?.subject_code ?? null,
        periods_per_week: s.periods_per_week,
        placed: placed.get(s.subject_id) ?? 0,
        teachers: [...(teachers.get(s.subject_id) ?? new Map()).entries()].map(([staff_id, name]) => ({ staff_id, name })),
      })),
      warnings,
    };
  },

  /** Replaces the whole grid of a section (every filled cell is sent; missing cells become empty). */
  async saveTimetable(input: SaveTimetableInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const target = await resolveTarget(school.school_id, input.class_id, input.section_id, t);
      const plan = await loadDayPlan(year.academic_year_id, t);
      const days = classDays(plan, target.cls.class_id);
      const [subjects, teachers] = await Promise.all([
        classSubjects(year.academic_year_id, target.cls.class_id, t),
        mappedTeachers(school.school_id, target.cls.class_id, target.section?.section_id ?? null, t),
      ]);
      const subjectNames = new Map(subjects.map((s) => [s.subject_id, s.subject?.subject_name ?? String(s.subject_id)]));
      const errors: FieldError[] = cellErrors(input.entries, days, subjectNames, teachers, target.label);
      if (errors.length) throw invalid(errors);

      let tt = await findTimetable(year.academic_year_id, target, t);
      if (!tt) {
        tt = await TrnTimetable.create(
          { school_id: school.school_id, academic_year_id: year.academic_year_id, class_id: target.cls.class_id, section_id: target.section?.section_id ?? null, created_by: actor.id, updated_by: actor.id },
          { transaction: t },
        );
        await tt.reload({ transaction: t });
      }
      const result = await writeCells(tt, input.entries, { subjectNames, teachers, days, actorId: actor.id, reason: input.reason ?? null, schoolId: school.school_id, t });

      // No teacher in two places at once (checked after writing so every timetable is seen with the new cells).
      const staffIds = [...new Set(input.entries.map((e) => e.staff_id).filter((x): x is number => !!x))];
      const clashes = (await findClashes(year.academic_year_id, staffIds, t)).filter((c) => c.a.timetable_id === tt!.timetable_id || c.b.timetable_id === tt!.timetable_id);
      if (clashes.length) {
        const byEntry = new Map(result.ids.map((x) => [x.entry_id, x.index]));
        throw ApiError.conflict(
          'Teacher clash',
          clashes.map((c) => {
            const index = byEntry.get(c.a.timetable_id === tt!.timetable_id ? c.a.entry_id : c.b.entry_id);
            return { field: index !== undefined ? `entries.${index}.staff_id` : 'entries', message: clashMessage(c) };
          }),
        );
      }
      await tt.update({ updated_by: actor.id }, { transaction: t });
      const placed = new Map<number, number>();
      for (const e of input.entries) placed.set(e.subject_id, (placed.get(e.subject_id) ?? 0) + 1);
      return {
        timetable: timetableView(tt),
        label: target.label,
        cells: input.entries.length,
        added: result.added,
        changed: result.changed,
        removed: result.removed,
        changes_logged: result.logged,
        short_of_plan: subjects
          .filter((s) => s.periods_per_week > (placed.get(s.subject_id) ?? 0))
          .map((s) => ({ subject_name: s.subject?.subject_name, periods_per_week: s.periods_per_week, placed: placed.get(s.subject_id) ?? 0 })),
      };
    });
  },

  /** Draft -> Published: teachers, parents and students see it from now on, and later changes are logged. */
  async publishTimetable(input: TimetableRef, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const target = await resolveTarget(school.school_id, input.class_id, input.section_id, t);
      const tt = await findTimetable(year.academic_year_id, target, t);
      if (!tt || (await TrnTimetableEntry.count({ where: { timetable_id: tt.timetable_id }, transaction: t })) === 0) {
        throw ApiError.conflict(`${target.label} has no timetable yet`, [{ field: 'class_id', message: 'Fill and save the grid before publishing' }]);
      }
      if (tt.status === 'Published') throw ApiError.conflict(`${target.label} timetable is already published`, [{ field: 'class_id', message: 'Changes to a published timetable apply as soon as they are saved' }]);
      await tt.update({ status: 'Published', published_on: new Date(), published_by: actor.id, updated_by: actor.id }, { transaction: t });
      await TrnTimetableChange.create({ timetable_id: tt.timetable_id, school_id: school.school_id, new_value: 'Published', changed_by: actor.id }, { transaction: t });
      return { timetable: timetableView(tt), label: target.label };
    });
  },

  /**
   * Copies a section's grid to another section (any class, any year). Periods are matched by day and period number;
   * subjects the target class doesn't study are skipped, teachers not mapped to the target are left empty.
   */
  async copyTimetable(input: CopyTimetableInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const fromYear = await academicYearService.resolve(school.school_id, input.from.academic_year_id, t, 'from.academic_year_id');
      const toYear = await academicYearService.resolve(school.school_id, input.to.academic_year_id, t, 'to.academic_year_id');
      const from = await resolveTarget(school.school_id, input.from.class_id, input.from.section_id, t, 'from.');
      const to = await resolveTarget(school.school_id, input.to.class_id, input.to.section_id, t, 'to.');
      if (fromYear.academic_year_id === toYear.academic_year_id && from.cls.class_id === to.cls.class_id && (from.section?.section_id ?? 0) === (to.section?.section_id ?? 0)) {
        throw invalid([{ field: 'to', message: 'Pick a different section to copy to' }]);
      }
      const source = await findTimetable(fromYear.academic_year_id, from, t);
      const sourceEntries = source ? await TrnTimetableEntry.findAll({ where: { timetable_id: source.timetable_id }, include: entryInclude, transaction: t }) : [];
      if (!sourceEntries.length) throw ApiError.notFound(`${from.label} (${fromYear.year_name}) has no timetable to copy`);

      let tt = await findTimetable(toYear.academic_year_id, to, t);
      const existing = tt ? await TrnTimetableEntry.count({ where: { timetable_id: tt.timetable_id }, transaction: t }) : 0;
      if (existing && !input.replace) throw ApiError.conflict(`${to.label} (${toYear.year_name}) already has a timetable`, [{ field: 'replace', message: 'Send replace: true to overwrite it' }]);

      const plan = await loadDayPlan(toYear.academic_year_id, t);
      const days = classDays(plan, to.cls.class_id);
      const [subjects, teachers] = await Promise.all([
        classSubjects(toYear.academic_year_id, to.cls.class_id, t),
        mappedTeachers(school.school_id, to.cls.class_id, to.section?.section_id ?? null, t),
      ]);
      const subjectNames = new Map(subjects.map((s) => [s.subject_id, s.subject?.subject_name ?? String(s.subject_id)]));
      const skipped: string[] = [];
      let teachersCleared = 0;
      const cells: SaveTimetableInput['entries'] = [];
      for (const e of sourceEntries) {
        const where = `${dayName(e.day_of_week)} ${e.slot?.label ?? ''}`;
        const day = days.find((d) => d.day_of_week === e.day_of_week);
        const slot = day?.slots.find((s) => s.slot_type === 'Period' && s.period_no === e.slot?.period_no);
        if (!slot) {
          skipped.push(`${where}: no such period on ${to.label}'s timings`);
          continue;
        }
        if (!subjectNames.has(e.subject_id)) {
          skipped.push(`${where}: ${to.cls.class_name} doesn't study ${e.subject?.subject_name}`);
          continue;
        }
        let staffId = e.staff_id;
        if (staffId && !teachers.get(e.subject_id)?.has(staffId)) {
          staffId = null;
          teachersCleared += 1;
        }
        cells.push({ day_of_week: e.day_of_week, slot_id: slot.slot_id, subject_id: e.subject_id, staff_id: staffId, room: e.room ?? undefined });
      }
      if (!tt) {
        tt = await TrnTimetable.create(
          { school_id: school.school_id, academic_year_id: toYear.academic_year_id, class_id: to.cls.class_id, section_id: to.section?.section_id ?? null, created_by: actor.id, updated_by: actor.id },
          { transaction: t },
        );
        await tt.reload({ transaction: t });
      }
      const written = await writeCells(tt, cells, { subjectNames, teachers, days, actorId: actor.id, reason: `Copied from ${from.label} (${fromYear.year_name})`, schoolId: school.school_id, t });

      // A copied teacher who'd be in two places at once is left empty in the copy.
      const clashes = (await findClashes(toYear.academic_year_id, [...new Set(cells.map((c) => c.staff_id).filter((x): x is number => !!x))], t)).filter(
        (c) => c.a.timetable_id === tt!.timetable_id || c.b.timetable_id === tt!.timetable_id,
      );
      const clearIds = new Set(clashes.map((c) => (c.a.timetable_id === tt!.timetable_id ? c.a.entry_id : c.b.entry_id)));
      if (clearIds.size) {
        await TrnTimetableEntry.update({ staff_id: null }, { where: { entry_id: [...clearIds] }, transaction: t });
        teachersCleared += clearIds.size;
      }
      await tt.update({ updated_by: actor.id }, { transaction: t });
      return {
        from: `${from.label} (${fromYear.year_name})`,
        to: `${to.label} (${toYear.year_name})`,
        timetable: timetableView(tt),
        copied: cells.length,
        replaced: existing,
        teachers_left_empty: teachersCleared,
        changes_logged: written.logged,
        skipped,
      };
    });
  },

  /** Cell changes after publishing, newest first. */
  async getTimetableChanges(query: TimetableQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const target = await resolveTarget(school.school_id, query.class_id, query.section_id);
    const tt = await findTimetable(year.academic_year_id, target);
    if (!tt) return { label: target.label, changes: [] };
    const rows = await TrnTimetableChange.findAll({ where: { timetable_id: tt.timetable_id }, order: [['changed_on', 'DESC'], ['change_id', 'DESC']], limit: 300 });
    const users = new Map((await MstUser.findAll({ where: { id: [...new Set(rows.map((r) => r.changed_by))] }, attributes: ['id', 'name'] })).map((u) => [u.id, u.name]));
    const slots = new Map((await MstBellSlot.findAll({ where: { slot_id: rows.map((r) => r.slot_id).filter((x): x is number => !!x) } })).map((s) => [s.slot_id, s.label]));
    return {
      label: target.label,
      changes: rows.map((r) => ({
        change_id: r.change_id,
        day: r.day_of_week ? dayName(r.day_of_week) : null,
        period: r.slot_id ? (slots.get(r.slot_id) ?? null) : null,
        old_value: r.old_value,
        new_value: r.new_value,
        reason: r.reason,
        changed_by: users.get(r.changed_by) ?? null,
        changed_on: r.changed_on,
      })),
    };
  },

  /** A teacher's week (staff view: drafts included and flagged). */
  async getTeacherTimetable(query: TeacherTimetableQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const staff = await MstStaff.findOne({ where: { staff_id: query.staff_id, school_id: school.school_id } });
    if (!staff) throw ApiError.notFound(`Staff ${query.staff_id} not found in this school`);
    return teacherWeek(staff, year, false);
  },

  /** The signed-in teacher's own week (published timetables only) and today's periods. */
  async getMyTimetable(actor: AuthTokenPayload) {
    const staff = await MstStaff.findOne({ where: { user_id: actor.id, school_id: actor.school_id ?? -1 } });
    if (!staff) throw ApiError.notFound('No staff record is linked to this login');
    const year = await academicYearService.resolve(staff.school_id, undefined);
    return teacherWeek(staff, year, true);
  },

  /** Teachers with no period at that time (any class), fewest periods that day first. */
  async getFreeTeachers(query: FreeTeachersQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const slot = await MstBellSlot.findOne({ where: { slot_id: query.slot_id } });
    const owner = slot ? await MstBellSchedule.findOne({ where: { schedule_id: slot.schedule_id, school_id: school.school_id }, attributes: ['schedule_id'] }) : null;
    if (!slot || !owner) throw ApiError.notFound(`Slot ${query.slot_id} not found in this school`);
    const start = minutesOf(hm(slot.start_time));
    const end = minutesOf(hm(slot.end_time));
    const [teachers, entries] = await Promise.all([
      MstStaff.findAll({
        where: { school_id: school.school_id, status: 'Active' },
        include: [{ model: MstStaffSubjectMapping, as: 'subjectMappings', attributes: ['subject_id'], required: true }],
        order: [['first_name', 'ASC']],
      }),
      TrnTimetableEntry.findAll({ where: { academic_year_id: year.academic_year_id, day_of_week: query.day_of_week, staff_id: { [Op.ne]: null } }, include: [{ model: MstBellSlot, as: 'slot' }] }),
    ]);
    const busy = new Set<number>();
    const load = new Map<number, number>();
    for (const e of entries) {
      const s = e.slot!;
      load.set(e.staff_id as number, (load.get(e.staff_id as number) ?? 0) + 1);
      if (minutesOf(hm(s.start_time)) < end && start < minutesOf(hm(s.end_time))) busy.add(e.staff_id as number);
    }
    return {
      day: dayName(query.day_of_week),
      time: `${hm(slot.start_time)}-${hm(slot.end_time)}`,
      free: teachers
        .filter((s) => !busy.has(s.staff_id))
        .map((s) => ({ staff_id: s.staff_id, name: staffName(s), employee_no: s.employee_no, periods_that_day: load.get(s.staff_id) ?? 0 }))
        .sort((a, b) => a.periods_that_day - b.periods_that_day),
    };
  },

  /** Parent / student: the child's class timetable, when published. */
  async getMyChildTimetable(query: MyChildTimetableQuery, actor: AuthTokenPayload) {
    const child = await resolveChild(actor, query.student_id);
    const placed = await childClass(child);
    const student = { id: child.id, first_name: child.first_name, st_registration_no: child.st_registration_no };
    if (!placed) return { student, label: null, published: false, days: [], rows: [], entries: [] };
    const section = placed.row.section_id ? await MstSchlClassSection.findByPk(placed.row.section_id) : null;
    const target: Target = { cls: placed.cls as MstSchlClass, section, label: sectionLabel(placed.cls, section) };
    const tt = await TrnTimetable.findOne({ where: { academic_year_id: placed.year.academic_year_id, class_id: target.cls.class_id, section_id: section?.section_id ?? null, status: 'Published' } });
    if (!tt) return { student, label: target.label, published: false, days: [], rows: [], entries: [] };
    const { days, rows, entries } = await gridOf(placed.year.academic_year_id, target, tt);
    return { student, academic_year: yearView(placed.year), label: target.label, published: true, today: todayDow(), days, rows, entries: entries.map(entryView) };
  },

  /** A printable PDF (A4 landscape) of a section's or a teacher's week. */
  async downloadTimetable(query: DownloadTimetableQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const full = await MstSchool.findByPk(school.school_id, { attributes: ['school_name', 'address', 'logo'] });
    if (query.staff_id) {
      const staff = await MstStaff.findOne({ where: { staff_id: query.staff_id, school_id: school.school_id } });
      if (!staff) throw ApiError.notFound(`Staff ${query.staff_id} not found in this school`);
      const week = await teacherWeek(staff, year, false);
      const maxP = Math.max(0, ...week.days.flatMap((d) => d.periods.map((p) => p.period_no ?? 0)));
      const rows = Array.from({ length: maxP }, (_, i) => ({ label: `Period ${i + 1}`, isBreak: false }));
      const cell = (day: number, r: number) => {
        const p = week.days.find((d) => d.day_of_week === day)?.periods.find((x) => x.period_no === r + 1);
        return p ? [`${p.class}`, p.subject_name ?? '', `${p.start_time}-${p.end_time}${p.room ? ` · ${p.room}` : ''}`] : [];
      };
      const buffer = await gridPdf(full, `Timetable: ${week.staff.name} (${week.staff.employee_no})`, year.year_name, week.days.map((d) => ({ day: d.day_of_week, name: d.day_name })), rows, cell);
      return { fileName: `timetable_${week.staff.employee_no}.pdf`, buffer };
    }
    const target = await resolveTarget(school.school_id, query.class_id as number, query.section_id);
    const tt = await findTimetable(year.academic_year_id, target);
    const { days, rows, entries } = await gridOf(year.academic_year_id, target, tt);
    const byCell = new Map(entries.map((e) => [`${e.day_of_week}:${e.slot_id}`, e]));
    const cell = (day: number, r: number) => {
      const slot = rows[r].slots[day];
      if (!slot) return ['-'];
      const e = byCell.get(`${day}:${slot.slot_id}`);
      return e ? [e.subject?.subject_name ?? '', staffName(e.staff) ?? '', e.room ?? ''] : [];
    };
    const buffer = await gridPdf(
      full,
      `Class timetable: ${target.label}${tt?.status === 'Draft' ? ' (DRAFT)' : ''}`,
      year.year_name,
      days.map((d) => ({ day: d.day_of_week, name: d.day_name })),
      rows.map((r) => ({ label: `${r.label}${r.start_time ? `\n${r.start_time}-${r.end_time}` : ''}`, isBreak: r.slot_type !== 'Period' })),
      cell,
    );
    return { fileName: `timetable_${target.label.replace(/[^A-Za-z0-9-]+/g, '_')}.pdf`, buffer };
  },
};

// --------------------------------------------------------------- helpers

/** Per-cell rules: working day, Period slot of that day's schedule, class subject, mapped active teacher. */
const cellErrors = (
  entries: SaveTimetableInput['entries'],
  days: ClassDay[],
  subjectNames: Map<number, string>,
  teachers: Map<number, Map<number, string>>,
  label: string,
): FieldError[] => {
  const errors: FieldError[] = [];
  entries.forEach((e, i) => {
    const day = days.find((d) => d.day_of_week === e.day_of_week);
    if (!day) return errors.push({ field: `entries.${i}.day_of_week`, message: `${dayName(e.day_of_week)} is not a working day for ${label}` });
    const slot = day.slots.find((s) => s.slot_id === e.slot_id);
    if (!slot) return errors.push({ field: `entries.${i}.slot_id`, message: `Slot ${e.slot_id} is not on ${label}'s ${dayName(e.day_of_week)} timings (${day.schedule_name})` });
    if (slot.slot_type !== 'Period') return errors.push({ field: `entries.${i}.slot_id`, message: `${slot.label} is a ${slot.slot_type.toLowerCase()}, not a period` });
    if (!subjectNames.has(e.subject_id)) return errors.push({ field: `entries.${i}.subject_id`, message: `Subject ${e.subject_id} is not a subject of ${label} this year (set class subjects first)` });
    if (e.staff_id && !teachers.get(e.subject_id)?.has(e.staff_id)) {
      errors.push({ field: `entries.${i}.staff_id`, message: `Staff ${e.staff_id} isn't an active teacher mapped to ${subjectNames.get(e.subject_id)} for ${label} (${dayName(e.day_of_week)} ${slot.label})` });
    }
    return undefined;
  });
  return errors;
};

interface WriteContext {
  subjectNames: Map<number, string>;
  teachers: Map<number, Map<number, string>>;
  days: ClassDay[];
  actorId: number;
  reason: string | null;
  schoolId: number;
  t: Transaction;
}

/** Brings the stored cells in line with `cells`; logs each change when the timetable is published. */
const writeCells = async (tt: TrnTimetable, cells: SaveTimetableInput['entries'], ctx: WriteContext) => {
  const { t } = ctx;
  const existing = await TrnTimetableEntry.findAll({ where: { timetable_id: tt.timetable_id }, include: entryInclude, transaction: t });
  const byKey = new Map(existing.map((e) => [`${e.day_of_week}:${e.slot_id}`, e]));
  const teacherName = (subjectId: number, staffId: number | null | undefined) => (staffId ? (ctx.teachers.get(subjectId)?.get(staffId) ?? null) : null);
  const log: { day: number; slot: number; old: string | null; now: string | null }[] = [];
  const ids: { entry_id: number; index: number }[] = [];
  let added = 0;
  let changed = 0;
  const wanted = new Set<string>();
  for (const [index, c] of cells.entries()) {
    const key = `${c.day_of_week}:${c.slot_id}`;
    wanted.add(key);
    const room = c.room ?? null;
    const staffId = c.staff_id ?? null;
    const now = cellText(ctx.subjectNames.get(c.subject_id), teacherName(c.subject_id, staffId), room);
    const row = byKey.get(key);
    if (!row) {
      const created = await TrnTimetableEntry.create(
        { timetable_id: tt.timetable_id, school_id: ctx.schoolId, academic_year_id: tt.academic_year_id, day_of_week: c.day_of_week, slot_id: c.slot_id, subject_id: c.subject_id, staff_id: staffId, room },
        { transaction: t },
      );
      ids.push({ entry_id: created.entry_id, index });
      added += 1;
      log.push({ day: c.day_of_week, slot: c.slot_id, old: null, now });
    } else {
      ids.push({ entry_id: row.entry_id, index });
      if (row.subject_id !== c.subject_id || row.staff_id !== staffId || (row.room ?? null) !== room) {
        const old = cellText(row.subject?.subject_name, staffName(row.staff), row.room);
        await row.update({ subject_id: c.subject_id, staff_id: staffId, room }, { transaction: t });
        changed += 1;
        log.push({ day: c.day_of_week, slot: c.slot_id, old, now });
      }
    }
  }
  const gone = existing.filter((e) => !wanted.has(`${e.day_of_week}:${e.slot_id}`));
  for (const e of gone) log.push({ day: e.day_of_week, slot: e.slot_id, old: cellText(e.subject?.subject_name, staffName(e.staff), e.room), now: null });
  if (gone.length) await TrnTimetableEntry.destroy({ where: { entry_id: gone.map((e) => e.entry_id) }, transaction: t });

  let logged = 0;
  if (tt.status === 'Published' && log.length) {
    await TrnTimetableChange.bulkCreate(
      log.map((l) => ({ timetable_id: tt.timetable_id, school_id: ctx.schoolId, day_of_week: l.day, slot_id: l.slot, old_value: l.old, new_value: l.now, reason: ctx.reason, changed_by: ctx.actorId })),
      { transaction: t },
    );
    logged = log.length;
  }
  return { added, changed, removed: gone.length, logged, ids };
};

/** A teacher's periods per working day, in time order. `publishedOnly`: the teacher's own view. */
const teacherWeek = async (staff: MstStaff, year: MstAcademicYear, publishedOnly: boolean) => {
  const entries = await TrnTimetableEntry.findAll({
    where: { academic_year_id: year.academic_year_id, staff_id: staff.staff_id },
    include: [
      ...entryInclude,
      {
        model: TrnTimetable,
        as: 'timetable',
        ...(publishedOnly ? { where: { status: 'Published' } } : {}),
        required: true,
        include: [
          { model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] },
          { model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'] },
        ],
      },
    ],
  });
  const plan = await loadDayPlan(year.academic_year_id);
  const working = [1, 2, 3, 4, 5, 6, 7].filter((d) => plan.schoolDays.get(d));
  const days = working.map((d) => ({
    day_of_week: d,
    day_name: dayName(d),
    periods: entries
      .filter((e) => e.day_of_week === d)
      .sort((a, b) => minutesOf(hm(a.slot?.start_time)) - minutesOf(hm(b.slot?.start_time)))
      .map((e) => ({
        entry_id: e.entry_id,
        slot_id: e.slot_id,
        period_no: e.slot?.period_no ?? null,
        label: e.slot?.label ?? '',
        start_time: hm(e.slot?.start_time),
        end_time: hm(e.slot?.end_time),
        class_id: e.timetable?.class_id,
        section_id: e.timetable?.section_id ?? null,
        class: sectionLabel(e.timetable?.class, e.timetable?.section),
        subject_name: e.subject?.subject_name ?? null,
        room: e.room,
        draft: e.timetable?.status === 'Draft',
      })),
  }));
  const today = todayDow();
  return {
    academic_year: yearView(year),
    staff: { staff_id: staff.staff_id, name: staffName(staff), employee_no: staff.employee_no },
    periods_per_week: entries.length,
    today: { day_of_week: today, day_name: dayName(today), periods: days.find((d) => d.day_of_week === today)?.periods ?? [] },
    days,
  };
};

/** A4 landscape grid: one column per day, one row per period (breaks shaded across). */
const gridPdf = (
  school: Pick<MstSchool, 'school_name' | 'address' | 'logo'> | null,
  title: string,
  yearName: string,
  days: { day: number; name: string }[],
  rows: { label: string; isBreak: boolean }[],
  cell: (day: number, row: number) => string[],
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const W = 842 - 60;
    let x = 30;
    const logoPath = school?.logo ? path.resolve(config.upload.dir, school.logo) : null;
    if (logoPath && existsSync(logoPath)) {
      try {
        doc.image(logoPath, 30, 24, { fit: [40, 40] });
        x = 80;
      } catch {
        /* unreadable logo: skip it */
      }
    }
    doc.font('Helvetica-Bold').fontSize(14).text(school?.school_name ?? '', x, 26, { width: W - x });
    doc.font('Helvetica').fontSize(8).fillColor('#555').text(school?.address ?? '', x, doc.y + 1, { width: W - x });
    doc.fillColor('#000').font('Helvetica-Bold').fontSize(12).text(title, 30, 72, { width: W, align: 'center' });
    doc.font('Helvetica').fontSize(8).fillColor('#555').text(`School year ${yearName}`, 30, doc.y + 1, { width: W, align: 'center' });

    const top = 104;
    const firstCol = 78;
    const colW = days.length ? (W - firstCol) / days.length : W - firstCol;
    const periodRows = rows.filter((r) => !r.isBreak).length || 1;
    const breakH = 14;
    const rowH = Math.min(52, Math.max(30, (595 - top - 40 - breakH * (rows.length - periodRows)) / periodRows));
    doc.strokeColor('#999').lineWidth(0.5);
    doc.rect(30, top, W, 18).fillAndStroke('#eeeeee', '#999');
    doc.fillColor('#000').font('Helvetica-Bold').fontSize(8);
    days.forEach((d, i) => doc.text(d.name, 30 + firstCol + i * colW, top + 5, { width: colW, align: 'center' }));
    let y = top + 18;
    rows.forEach((r, ri) => {
      const h = r.isBreak ? breakH : rowH;
      if (r.isBreak) {
        doc.rect(30, y, W, h).fillAndStroke('#f6f6f6', '#999');
        doc.fillColor('#666').font('Helvetica-Oblique').fontSize(7).text(r.label.replace('\n', '  '), 30, y + 3.5, { width: W, align: 'center' });
      } else {
        doc.rect(30, y, firstCol, h).stroke();
        doc.fillColor('#000').font('Helvetica-Bold').fontSize(7.5).text(r.label, 33, y + 4, { width: firstCol - 6 });
        days.forEach((d, i) => {
          const cx = 30 + firstCol + i * colW;
          doc.rect(cx, y, colW, h).stroke();
          const lines = cell(d.day, ri);
          if (lines[0]) doc.fillColor('#000').font('Helvetica-Bold').fontSize(8).text(lines[0], cx + 3, y + 4, { width: colW - 6, height: 10, ellipsis: true });
          if (lines[1]) doc.fillColor('#333').font('Helvetica').fontSize(7).text(lines[1], cx + 3, y + 15, { width: colW - 6, height: 9, ellipsis: true });
          if (lines[2]) doc.fillColor('#666').font('Helvetica').fontSize(6.5).text(lines[2], cx + 3, y + 25, { width: colW - 6, height: 9, ellipsis: true });
        });
      }
      y += h;
    });
    doc.page.margins.bottom = 0; // the footer sits in the bottom margin: don't let it open a new page
    doc.fillColor('#888').font('Helvetica').fontSize(7).text(`Printed ${todayInIndia()}`, 30, 572, { width: W, align: 'right', lineBreak: false });
    doc.end();
  });
