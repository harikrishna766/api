/**
 * Periods setup: bell schedules (timings) per school year, which schedule each weekday uses, classes that follow another
 * schedule on some days, and copying all of it from another year. Every write locks the school row first.
 */
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import {
  sequelize,
  MstBellSchedule,
  MstBellSlot,
  MstClassDaySchedule,
  MstSchlClass,
  MstSchoolDay,
  TrnTimetableEntry,
} from '../models';
import type { SlotType } from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type {
  CopyBellSchedulesInput,
  SaveBellScheduleInput,
  SaveClassSchedulesInput,
  SaveSchoolDaysInput,
  YearQuery,
} from '../validators/timetable.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import { clashMessage, dayName, findClashes, hiddenCells, loadDayPlan, loadSchedules } from './timetable-core';

const access = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, 'You can only manage timetables of your own school');
const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const lock = (schoolId: number, t: Transaction) => schoolRepository.findByIdForUpdate(schoolId, t);
const yearView = (y: { academic_year_id: number; year_name: string }) => ({ academic_year_id: y.academic_year_id, year_name: y.year_name });

const defaultLabel = (type: SlotType, periodNo: number | null) => (type === 'Period' ? `Period ${periodNo}` : type);

export const timetableSetupService = {
  /** Schedules with their slots, the weekday plan and the classes with their own schedule on some days. */
  async getBellSchedules(query: YearQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const [plan, classes] = await Promise.all([
      loadDayPlan(year.academic_year_id),
      MstSchlClass.findAll({ where: { school_id: school.school_id, status: 'Active' }, order: [['class_order', 'ASC'], ['class_id', 'ASC']] }),
    ]);
    return {
      academic_year: yearView(year),
      schedules: [...plan.schedules.values()],
      days_configured: plan.configured,
      days: [1, 2, 3, 4, 5, 6, 7].map((d) => ({ day_of_week: d, day_name: dayName(d), schedule_id: plan.schoolDays.get(d) ?? null })),
      class_schedules: classes
        .filter((c) => plan.classDays.has(c.class_id))
        .map((c) => ({
          class_id: c.class_id,
          class_name: c.class_name,
          days: [...plan.classDays.get(c.class_id)!.entries()].sort((a, b) => a[0] - b[0]).map(([d, s]) => ({ day_of_week: d, day_name: dayName(d), schedule_id: s })),
        })),
    };
  },

  /** Creates or updates one schedule with all its rows. */
  async saveBellSchedule(input: SaveBellScheduleInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      let schedule: MstBellSchedule | null = null;
      if (input.schedule_id) {
        schedule = await MstBellSchedule.findOne({ where: { schedule_id: input.schedule_id, school_id: school.school_id }, transaction: t });
        if (!schedule) throw ApiError.notFound(`Schedule ${input.schedule_id} not found in this school`);
      }
      const yearId = schedule?.academic_year_id ?? year.academic_year_id;
      const others = await MstBellSchedule.count({ where: { academic_year_id: yearId, ...(schedule ? { schedule_id: { [Op.ne]: schedule.schedule_id } } : {}) }, transaction: t });
      const isDefault = input.is_default ?? (schedule ? schedule.is_default : others === 0);
      try {
        if (schedule) await schedule.update({ schedule_name: input.schedule_name, is_default: isDefault, updated_by: actor.id }, { transaction: t });
        else schedule = await MstBellSchedule.create({ school_id: school.school_id, academic_year_id: yearId, schedule_name: input.schedule_name, is_default: isDefault, created_by: actor.id, updated_by: actor.id }, { transaction: t });
      } catch (e) {
        if (e instanceof UniqueConstraintError) throw ApiError.conflict('Schedule name already used', [{ field: 'schedule_name', message: `${input.schedule_name} already exists for this year` }]);
        throw e;
      }
      if (isDefault) await MstBellSchedule.update({ is_default: false }, { where: { academic_year_id: yearId, schedule_id: { [Op.ne]: schedule.schedule_id } }, transaction: t });

      // Slots: keep / update those with a slot_id, add the rest, remove the missing ones (unless used in a timetable).
      const existing = await MstBellSlot.findAll({ where: { schedule_id: schedule.schedule_id }, transaction: t });
      const byId = new Map(existing.map((s) => [s.slot_id, s]));
      const used = new Set(
        (await TrnTimetableEntry.findAll({ attributes: ['slot_id'], where: { slot_id: existing.map((s) => s.slot_id) }, group: ['slot_id'], transaction: t })).map((e) => e.slot_id),
      );
      const errors: FieldError[] = [];
      input.slots.forEach((s, i) => {
        if (s.slot_id && !byId.has(s.slot_id)) errors.push({ field: `slots.${i}.slot_id`, message: `Slot ${s.slot_id} is not part of this schedule` });
        if (s.slot_id && used.has(s.slot_id) && s.slot_type !== 'Period') errors.push({ field: `slots.${i}.slot_type`, message: `${byId.get(s.slot_id)?.label} has timetable periods: it must stay a Period` });
      });
      const keep = new Set(input.slots.map((s) => s.slot_id).filter(Boolean));
      for (const s of existing) {
        if (!keep.has(s.slot_id) && used.has(s.slot_id)) errors.push({ field: 'slots', message: `${s.label} (${s.start_time.slice(0, 5)}) has timetable periods: remove them from the timetables first` });
      }
      if (errors.length) throw ApiError.conflict('Schedule rows in use', errors);

      await MstBellSlot.destroy({ where: { schedule_id: schedule.schedule_id, slot_id: { [Op.notIn]: [...keep, 0] as number[] } }, transaction: t });
      let periodNo = 0;
      for (const [i, s] of input.slots.entries()) {
        const no = s.slot_type === 'Period' ? (periodNo += 1) : null;
        const values = { slot_order: i + 1, slot_type: s.slot_type, period_no: no, label: s.label ?? defaultLabel(s.slot_type, no), start_time: s.start_time, end_time: s.end_time };
        if (s.slot_id) await byId.get(s.slot_id)!.update(values, { transaction: t });
        else await MstBellSlot.create({ schedule_id: schedule.schedule_id, ...values }, { transaction: t });
      }

      // New times must not make a teacher be in two places at once.
      const staffIds = (
        await TrnTimetableEntry.findAll({ attributes: ['staff_id'], where: { slot_id: [...keep] as number[], staff_id: { [Op.ne]: null } }, group: ['staff_id'], transaction: t })
      ).map((e) => e.staff_id as number);
      const clashes = await findClashes(yearId, staffIds, t);
      if (clashes.length) throw ApiError.conflict('New timings make teachers clash', clashes.slice(0, 20).map((c) => ({ field: 'slots', message: clashMessage(c) })));

      const saved = (await loadSchedules(yearId, t)).find((x) => x.schedule_id === schedule!.schedule_id);
      return { schedule: saved, hidden_cells: await hiddenCells(yearId, t) };
    });
  },

  async deleteBellSchedule(id: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const schedule = await MstBellSchedule.findOne({ where: { schedule_id: id, school_id: school.school_id }, include: [{ model: MstBellSlot, as: 'slots' }], transaction: t });
      if (!schedule) throw ApiError.notFound(`Schedule ${id} not found in this school`);
      const [days, classes, cells] = await Promise.all([
        MstSchoolDay.count({ where: { schedule_id: id }, transaction: t }),
        MstClassDaySchedule.count({ where: { schedule_id: id }, transaction: t }),
        TrnTimetableEntry.count({ where: { slot_id: (schedule.slots ?? []).map((s) => s.slot_id) }, transaction: t }),
      ]);
      if (days || classes || cells) {
        throw ApiError.conflict(`${schedule.schedule_name} is in use`, [
          { field: 'schedule_id', message: `Used by ${days} weekday(s), ${classes} class day(s) and ${cells} timetable period(s): change those first` },
        ]);
      }
      await schedule.destroy({ transaction: t });
      if (schedule.is_default) {
        const next = await MstBellSchedule.findOne({ where: { academic_year_id: schedule.academic_year_id }, order: [['schedule_id', 'ASC']], transaction: t });
        if (next) await next.update({ is_default: true }, { transaction: t });
      }
      return { schedule_id: id, deleted: true };
    });
  },

  /** The schedule of every weekday (days left out = holiday). */
  async saveSchoolDays(input: SaveSchoolDaysInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const schedules = new Set((await MstBellSchedule.findAll({ where: { academic_year_id: year.academic_year_id }, attributes: ['schedule_id'], transaction: t })).map((s) => s.schedule_id));
      const errors: FieldError[] = [];
      input.days.forEach((d, i) => {
        if (d.schedule_id !== null && !schedules.has(d.schedule_id)) errors.push({ field: `days.${i}.schedule_id`, message: `Schedule ${d.schedule_id} is not a schedule of ${year.year_name}` });
      });
      if (errors.length) throw invalid(errors);
      if (!input.days.some((d) => d.schedule_id !== null)) throw invalid([{ field: 'days', message: 'At least one day must be a working day' }]);
      const wanted = new Map(input.days.map((d) => [d.day_of_week, d.schedule_id]));
      for (let d = 1; d <= 7; d += 1) {
        await MstSchoolDay.upsert(
          { school_id: school.school_id, academic_year_id: year.academic_year_id, day_of_week: d, schedule_id: wanted.get(d) ?? null, updated_by: actor.id },
          { transaction: t },
        );
      }
      // A day that became a holiday has no class-specific schedule either.
      const holidays = [1, 2, 3, 4, 5, 6, 7].filter((d) => !wanted.get(d));
      await MstClassDaySchedule.destroy({ where: { academic_year_id: year.academic_year_id, day_of_week: holidays }, transaction: t });
      const clashes = await findClashes(year.academic_year_id, await teachersOfYear(year.academic_year_id, t), t);
      if (clashes.length) throw ApiError.conflict('These timings make teachers clash', clashes.slice(0, 20).map((c) => ({ field: 'days', message: clashMessage(c) })));
      return { academic_year: yearView(year), working_days: input.days.filter((d) => d.schedule_id).length, hidden_cells: await hiddenCells(year.academic_year_id, t) };
    });
  },

  /** Classes that follow another schedule on some (default: all working) days; schedule_id null = back to the school's. */
  async saveClassSchedules(input: SaveClassSchedulesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const classes = await MstSchlClass.findAll({ where: { school_id: school.school_id, class_id: input.class_ids, status: 'Active' }, transaction: t });
      const found = new Set(classes.map((c) => c.class_id));
      const errors: FieldError[] = input.class_ids.filter((id) => !found.has(id)).map((id) => ({ field: 'class_ids', message: `Class ${id} is not an active class of this school` }));
      if (input.schedule_id !== null) {
        const s = await MstBellSchedule.findOne({ where: { schedule_id: input.schedule_id, academic_year_id: year.academic_year_id }, transaction: t });
        if (!s) errors.push({ field: 'schedule_id', message: `Schedule ${input.schedule_id} is not a schedule of ${year.year_name}` });
      }
      if (errors.length) throw invalid(errors);
      const plan = await loadDayPlan(year.academic_year_id, t);
      const workingDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => plan.schoolDays.get(d));
      const days = input.days ?? workingDays;
      const off = days.filter((d) => !workingDays.includes(d));
      if (off.length) throw invalid([{ field: 'days', message: `${off.map(dayName).join(', ')} ${off.length > 1 ? 'are holidays' : 'is a holiday'} for the school` }]);
      if (input.schedule_id === null) {
        await MstClassDaySchedule.destroy({ where: { academic_year_id: year.academic_year_id, class_id: input.class_ids, day_of_week: days }, transaction: t });
      } else {
        for (const classId of input.class_ids) {
          for (const d of days) {
            await MstClassDaySchedule.upsert(
              { school_id: school.school_id, academic_year_id: year.academic_year_id, class_id: classId, day_of_week: d, schedule_id: input.schedule_id, updated_by: actor.id },
              { transaction: t },
            );
          }
        }
      }
      const clashes = await findClashes(year.academic_year_id, await teachersOfYear(year.academic_year_id, t), t);
      if (clashes.length) throw ApiError.conflict('These timings make teachers clash', clashes.slice(0, 20).map((c) => ({ field: 'schedule_id', message: clashMessage(c) })));
      return { academic_year: yearView(year), classes: input.class_ids.length, days: days.map(dayName), hidden_cells: await hiddenCells(year.academic_year_id, t) };
    });
  },

  /** Copies schedules, weekdays and class schedules to a year that has none yet. */
  async copyBellSchedules(input: CopyBellSchedulesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const from = await academicYearService.resolve(school.school_id, input.from_academic_year_id, t, 'from_academic_year_id');
      const to = await academicYearService.resolve(school.school_id, input.to_academic_year_id, t, 'to_academic_year_id');
      if (await MstBellSchedule.count({ where: { academic_year_id: to.academic_year_id }, transaction: t })) {
        throw ApiError.conflict(`${to.year_name} already has schedules`, [{ field: 'to_academic_year_id', message: 'Copy only into a year without schedules' }]);
      }
      const sources = await MstBellSchedule.findAll({ where: { academic_year_id: from.academic_year_id }, include: [{ model: MstBellSlot, as: 'slots' }], transaction: t });
      if (!sources.length) throw ApiError.notFound(`${from.year_name} has no schedules to copy`);
      const idMap = new Map<number, number>();
      for (const s of sources) {
        const copy = await MstBellSchedule.create(
          { school_id: school.school_id, academic_year_id: to.academic_year_id, schedule_name: s.schedule_name, is_default: s.is_default, created_by: actor.id, updated_by: actor.id },
          { transaction: t },
        );
        idMap.set(s.schedule_id, copy.schedule_id);
        await MstBellSlot.bulkCreate(
          (s.slots ?? []).map((x) => ({ schedule_id: copy.schedule_id, slot_order: x.slot_order, slot_type: x.slot_type, period_no: x.period_no, label: x.label, start_time: x.start_time, end_time: x.end_time })),
          { transaction: t },
        );
      }
      const days = await MstSchoolDay.findAll({ where: { academic_year_id: from.academic_year_id }, transaction: t });
      for (const d of days) {
        await MstSchoolDay.create(
          { school_id: school.school_id, academic_year_id: to.academic_year_id, day_of_week: d.day_of_week, schedule_id: d.schedule_id ? (idMap.get(d.schedule_id) ?? null) : null, updated_by: actor.id },
          { transaction: t },
        );
      }
      const overrides = await MstClassDaySchedule.findAll({ where: { academic_year_id: from.academic_year_id }, transaction: t });
      const activeClasses = new Set((await MstSchlClass.findAll({ where: { school_id: school.school_id, status: 'Active' }, attributes: ['class_id'], transaction: t })).map((c) => c.class_id));
      let classDays = 0;
      for (const o of overrides) {
        if (!activeClasses.has(o.class_id) || !idMap.has(o.schedule_id)) continue;
        await MstClassDaySchedule.create(
          { school_id: school.school_id, academic_year_id: to.academic_year_id, class_id: o.class_id, day_of_week: o.day_of_week, schedule_id: idMap.get(o.schedule_id)!, updated_by: actor.id },
          { transaction: t },
        );
        classDays += 1;
      }
      return { from: from.year_name, to: to.year_name, schedules: sources.length, days: days.length, class_days: classDays };
    });
  },
};

const teachersOfYear = async (academicYearId: number, t: Transaction) =>
  (
    await TrnTimetableEntry.findAll({ attributes: ['staff_id'], where: { academic_year_id: academicYearId, staff_id: { [Op.ne]: null } }, group: ['staff_id'], transaction: t })
  ).map((e) => e.staff_id as number);
