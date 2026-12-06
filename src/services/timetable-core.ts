/**
 * Timetable rules shared by setup, the grid editor, teacher / family views and the PDF:
 *  - which schedule (timings) a class follows on each weekday
 *  - grid rows that line up days with different schedules by period number
 *  - teacher clashes: one teacher in two places at overlapping times on the same day (any class, any schedule)
 */
import { Op, Transaction } from 'sequelize';
import {
  DAY_NAMES,
  MstBellSchedule,
  MstBellSlot,
  MstClassDaySchedule,
  MstSchlClass,
  MstSchlClassSection,
  MstSchoolDay,
  MstSchoolSubject,
  MstStaff,
  TrnTimetable,
  TrnTimetableEntry,
} from '../models';
import { minutesOf } from '../validators/exam.validator';

export const hm = (t: string | null | undefined): string => (t ? t.slice(0, 5) : '');
export const dayName = (d: number): string => DAY_NAMES[d] ?? String(d);
export const staffName = (s: Pick<MstStaff, 'first_name' | 'last_name'> | null | undefined): string | null =>
  s ? `${s.first_name}${s.last_name ? ` ${s.last_name}` : ''}` : null;
export const sectionLabel = (cls: { class_name: string } | null | undefined, section: { section_name: string } | null | undefined): string =>
  `${cls?.class_name ?? ''}${section ? `-${section.section_name}` : ''}`;

export const slotView = (s: MstBellSlot) => ({
  slot_id: s.slot_id,
  slot_order: s.slot_order,
  slot_type: s.slot_type,
  period_no: s.period_no,
  label: s.label,
  start_time: hm(s.start_time),
  end_time: hm(s.end_time),
});
export type SlotView = ReturnType<typeof slotView>;

export const scheduleView = (s: MstBellSchedule) => ({
  schedule_id: s.schedule_id,
  schedule_name: s.schedule_name,
  is_default: !!s.is_default,
  slots: [...(s.slots ?? [])].sort((a, b) => a.slot_order - b.slot_order).map(slotView),
});
export type ScheduleView = ReturnType<typeof scheduleView>;

// ----------------------------------------------------------------- day plan

export interface DayPlan {
  schedules: Map<number, ScheduleView>;
  /** day -> schedule_id (null = holiday). */
  schoolDays: Map<number, number | null>;
  /** class_id -> day -> schedule_id */
  classDays: Map<number, Map<number, number>>;
  /** false = days never saved: Monday-Saturday use the default schedule. */
  configured: boolean;
}

export const loadSchedules = async (academicYearId: number, t?: Transaction): Promise<ScheduleView[]> =>
  (
    await MstBellSchedule.findAll({
      where: { academic_year_id: academicYearId },
      include: [{ model: MstBellSlot, as: 'slots' }],
      order: [
        ['is_default', 'DESC'],
        ['schedule_name', 'ASC'],
      ],
      transaction: t,
    })
  ).map(scheduleView);

export const loadDayPlan = async (academicYearId: number, t?: Transaction): Promise<DayPlan> => {
  const [schedules, days, overrides] = await Promise.all([
    loadSchedules(academicYearId, t),
    MstSchoolDay.findAll({ where: { academic_year_id: academicYearId }, transaction: t }),
    MstClassDaySchedule.findAll({ where: { academic_year_id: academicYearId }, transaction: t }),
  ]);
  const schoolDays = new Map<number, number | null>();
  const fallback = schedules.find((s) => s.is_default) ?? schedules[0];
  if (days.length > 0) for (const d of days) schoolDays.set(d.day_of_week, d.schedule_id);
  else for (let d = 1; d <= 7; d += 1) schoolDays.set(d, d <= 6 && fallback ? fallback.schedule_id : null);
  const classDays = new Map<number, Map<number, number>>();
  for (const o of overrides) {
    if (!classDays.has(o.class_id)) classDays.set(o.class_id, new Map());
    classDays.get(o.class_id)!.set(o.day_of_week, o.schedule_id);
  }
  return { schedules: new Map(schedules.map((s) => [s.schedule_id, s])), schoolDays, classDays, configured: days.length > 0 };
};

export interface ClassDay {
  day_of_week: number;
  day_name: string;
  schedule_id: number;
  schedule_name: string;
  slots: SlotView[];
}

/** The class's working days with the schedule each one follows (holidays left out). */
export const classDays = (plan: DayPlan, classId: number): ClassDay[] => {
  const result: ClassDay[] = [];
  for (let d = 1; d <= 7; d += 1) {
    const base = plan.schoolDays.get(d);
    if (!base) continue;
    const scheduleId = plan.classDays.get(classId)?.get(d) ?? base;
    const s = plan.schedules.get(scheduleId);
    if (s) result.push({ day_of_week: d, day_name: dayName(d), schedule_id: s.schedule_id, schedule_name: s.schedule_name, slots: s.slots });
  }
  return result;
};

/**
 * Grid rows: the slots of the schedule most days use, plus extra period numbers other days have. Each row says which
 * slot it is on each day (Period rows match by period number, other rows by position among non-period rows).
 */
export const gridRows = (days: ClassDay[]) => {
  if (days.length === 0) return [];
  const counts = new Map<number, number>();
  for (const d of days) counts.set(d.schedule_id, (counts.get(d.schedule_id) ?? 0) + 1);
  const mainId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const main = days.find((d) => d.schedule_id === mainId)!.slots;
  const rows = main.map((s) => ({ slot_type: s.slot_type, label: s.label, period_no: s.period_no, start_time: s.start_time, end_time: s.end_time }));
  const maxPeriod = Math.max(0, ...days.flatMap((d) => d.slots.map((s) => s.period_no ?? 0)));
  const mainMax = Math.max(0, ...main.map((s) => s.period_no ?? 0));
  for (let p = mainMax + 1; p <= maxPeriod; p += 1) rows.push({ slot_type: 'Period', label: `Period ${p}`, period_no: p, start_time: '', end_time: '' });
  return rows.map((row, index) => {
    const breakIndex = row.slot_type === 'Period' ? -1 : main.slice(0, index + 1).filter((s) => s.slot_type !== 'Period').length - 1;
    const slots: Record<number, SlotView | null> = {};
    for (const d of days) {
      slots[d.day_of_week] =
        row.slot_type === 'Period'
          ? (d.slots.find((s) => s.slot_type === 'Period' && s.period_no === row.period_no) ?? null)
          : (d.slots.filter((s) => s.slot_type !== 'Period')[breakIndex] ?? null);
    }
    return { ...row, slots };
  });
};

// ------------------------------------------------------------ entries / text

export const entryInclude = [
  { model: MstBellSlot, as: 'slot' },
  { model: MstSchoolSubject, as: 'subject', attributes: ['subject_id', 'subject_name', 'subject_code'] },
  { model: MstStaff, as: 'staff', attributes: ['staff_id', 'first_name', 'last_name', 'employee_no'] },
];

export const entryView = (e: TrnTimetableEntry) => ({
  entry_id: e.entry_id,
  day_of_week: e.day_of_week,
  slot_id: e.slot_id,
  subject_id: e.subject_id,
  subject_name: e.subject?.subject_name ?? null,
  subject_code: e.subject?.subject_code ?? null,
  staff_id: e.staff_id,
  staff_name: staffName(e.staff),
  room: e.room,
});

/** "Mathematics · Anitha Reddy · Lab 2" for the change log. */
export const cellText = (subject: string | null | undefined, teacher: string | null | undefined, room: string | null | undefined): string =>
  [subject ?? '?', teacher ?? 'no teacher', room].filter(Boolean).join(' · ');

// ------------------------------------------------------------------ clashes

export interface Clash {
  staff_id: number;
  staff_name: string | null;
  day_of_week: number;
  /** The two cells, as "6-A Period 3 (09:45-10:30)". */
  a: { entry_id: number; timetable_id: number; text: string };
  b: { entry_id: number; timetable_id: number; text: string };
}

/** Every overlap between periods of these teachers in the year (any class, any schedule). */
export const findClashes = async (academicYearId: number, staffIds: number[], t?: Transaction): Promise<Clash[]> => {
  if (staffIds.length === 0) return [];
  const rows = await TrnTimetableEntry.findAll({
    where: { academic_year_id: academicYearId, staff_id: { [Op.in]: staffIds } },
    include: [
      { model: MstBellSlot, as: 'slot' },
      { model: MstStaff, as: 'staff', attributes: ['staff_id', 'first_name', 'last_name'] },
      {
        model: TrnTimetable,
        as: 'timetable',
        attributes: ['timetable_id', 'class_id', 'section_id'],
        include: [
          { model: MstSchlClass, as: 'class', attributes: ['class_name'] },
          { model: MstSchlClassSection, as: 'section', attributes: ['section_name'] },
        ],
      },
    ],
    transaction: t,
  });
  const text = (e: TrnTimetableEntry) =>
    `${sectionLabel(e.timetable?.class, e.timetable?.section)} ${e.slot?.label ?? ''} (${hm(e.slot?.start_time)}-${hm(e.slot?.end_time)})`;
  const groups = new Map<string, TrnTimetableEntry[]>();
  for (const e of rows) {
    const key = `${e.staff_id}:${e.day_of_week}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const clashes: Clash[] = [];
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (!a.slot || !b.slot) continue;
        const overlap = minutesOf(hm(a.slot.start_time)) < minutesOf(hm(b.slot.end_time)) && minutesOf(hm(b.slot.start_time)) < minutesOf(hm(a.slot.end_time));
        if (!overlap) continue;
        clashes.push({
          staff_id: a.staff_id as number,
          staff_name: staffName(a.staff),
          day_of_week: a.day_of_week,
          a: { entry_id: a.entry_id, timetable_id: a.timetable_id, text: text(a) },
          b: { entry_id: b.entry_id, timetable_id: b.timetable_id, text: text(b) },
        });
      }
    }
  }
  return clashes;
};

export const clashMessage = (c: Clash) => `${c.staff_name ?? 'Teacher'} is in ${c.a.text} and ${c.b.text} on ${dayName(c.day_of_week)}`;

/** Cells whose period isn't on the class's day schedule any more (after timings / days changed): not shown. */
export const hiddenCells = async (academicYearId: number, t?: Transaction): Promise<number> => {
  const plan = await loadDayPlan(academicYearId, t);
  const entries = await TrnTimetableEntry.findAll({
    where: { academic_year_id: academicYearId },
    attributes: ['entry_id', 'day_of_week', 'slot_id'],
    include: [{ model: TrnTimetable, as: 'timetable', attributes: ['class_id'] }],
    transaction: t,
  });
  const cache = new Map<number, ClassDay[]>();
  let hidden = 0;
  for (const e of entries) {
    const classId = e.timetable?.class_id as number;
    if (!cache.has(classId)) cache.set(classId, classDays(plan, classId));
    const day = cache.get(classId)!.find((d) => d.day_of_week === e.day_of_week);
    if (!day || !day.slots.some((s) => s.slot_id === e.slot_id && s.slot_type === 'Period')) hidden += 1;
  }
  return hidden;
};
