/**
 * Class teachers per school year (trn_class_teachers):
 *  - each class, or each section of a class with sections, has at most one class teacher in a year;
 *  - a teacher may look after any number of classes (a warning above SOFT_LIMIT, never a refusal);
 *  - only Active teaching staff (teacher / class teacher) can be assigned;
 *  - past years are read-only;
 *  - every change is logged in trn_class_teacher_changes.
 *
 * Roles follow the register of the current year: a teacher given a class becomes a class teacher, and a class
 * teacher left with no class becomes a teacher. mst_staff.class_teacher_class_id / section_id are kept equal to
 * the teacher's first class of the current year, for older readers.
 */
import { Op, Transaction } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstSchlClass,
  MstSchlClassSection,
  MstStaff,
  MstUser,
  ROLE_NAMES,
  TrnClassTeacher,
  TrnClassTeacherChange,
} from '../models';
import type { ClassTeacherAction } from '../models';
import { AuthTokenPayload } from '../types';
import type { FieldError } from '../middlewares/validate.middleware';
import { ApiError } from '../utils';
import { todayInIndia, type SchoolHeaders } from '../validators/student.validator';
import type {
  AssignClassTeacherInput,
  ClassRefInput,
  ClassTeacherChangesQuery,
  ClassTeacherYearQuery,
  CopyClassTeachersInput,
  RemoveClassTeacherInput,
  SaveTeacherClassesInput,
} from '../validators/class-teacher.validator';
import { academicYearService } from './academic-year.service';
import { roleService } from './role.service';
import { assertSchoolAccess } from './school-access.service';

/** Above this many classes the reply carries a warning (no hard limit). */
export const SOFT_LIMIT = 2;

const badRequest = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const fullName = (s: Pick<MstStaff, 'first_name' | 'last_name'>) => `${s.first_name}${s.last_name ? ` ${s.last_name}` : ''}`;
const keyOf = (classId: number, sectionId: number | null | undefined) => `${classId}:${sectionId ?? 0}`;

// ------------------------------------------------------------------ slots

/** A place that can have a class teacher: a section, or a class without sections. */
interface Slot {
  class_id: number;
  class_name: string;
  section_id: number | null;
  section_name: string | null;
  label: string;
}

/** Every active class (in order) and section of the school, as slots. */
const slotsOf = async (schoolId: number, t?: Transaction): Promise<Slot[]> => {
  const classes = await MstSchlClass.findAll({
    where: { school_id: schoolId, status: 'Active' },
    include: [{ model: MstSchlClassSection, as: 'sections', required: false, where: { status: 'Active' } }],
    order: [['class_order', 'ASC'], ['class_id', 'ASC']],
    transaction: t,
  });
  return classes.flatMap((c): Slot[] => {
    const sections = [...((c as unknown as { sections?: MstSchlClassSection[] }).sections ?? [])].sort((a, b) => a.section_name.localeCompare(b.section_name));
    if (!sections.length) return [{ class_id: c.class_id, class_name: c.class_name, section_id: null, section_name: null, label: c.class_name }];
    return sections.map((s) => ({ class_id: c.class_id, class_name: c.class_name, section_id: s.section_id, section_name: s.section_name, label: `${c.class_name}-${s.section_name}` }));
  });
};

/** The slots asked for, checked: active class of the school, a section of that class, a section when it has some. */
const resolveSlots = (slots: Slot[], refs: ClassRefInput[], field: (i: number) => string): Slot[] => {
  const errors: FieldError[] = [];
  const out: Slot[] = [];
  const seen = new Set<string>();
  refs.forEach((r, i) => {
    const ofClass = slots.filter((s) => s.class_id === r.class_id);
    if (!ofClass.length) return void errors.push({ field: `${field(i)}.class_id`, message: `Class ${r.class_id} is not an active class of this school` });
    const hasSections = ofClass[0].section_id !== null;
    if (hasSections && !r.section_id) {
      return void errors.push({ field: `${field(i)}.section_id`, message: `section_id is required: class ${ofClass[0].class_name} has sections ${ofClass.map((s) => s.section_name).join(', ')}` });
    }
    const slot = hasSections ? ofClass.find((s) => s.section_id === r.section_id) : ofClass[0];
    if (!slot) return void errors.push({ field: `${field(i)}.section_id`, message: `Section ${r.section_id} is not an active section of class ${ofClass[0].class_name}` });
    if (!hasSections && r.section_id) return void errors.push({ field: `${field(i)}.section_id`, message: `Class ${ofClass[0].class_name} has no sections` });
    const key = keyOf(slot.class_id, slot.section_id);
    if (seen.has(key)) return void errors.push({ field: field(i), message: `${slot.label} is listed twice` });
    seen.add(key);
    out.push(slot);
  });
  if (errors.length) throw badRequest(errors);
  return out;
};

// ------------------------------------------------------------- years, staff

/** The year, and whether it can still be changed (not ended). */
const yearOf = async (schoolId: number, yearId: number | undefined, t?: Transaction) => {
  const year = await academicYearService.resolve(schoolId, yearId, t);
  return { year, editable: year.end_date >= todayInIndia() };
};
const assertEditable = (y: { year: MstAcademicYear; editable: boolean }) => {
  if (!y.editable) throw ApiError.conflict(`${y.year.year_name} has ended: its class teachers can no longer be changed`);
};

const teachingRoleIds = async () => ({
  teacher: await roleService.getRoleIdByName(ROLE_NAMES.TEACHER),
  classTeacher: await roleService.getRoleIdByName(ROLE_NAMES.CLASS_TEACHER),
});

/** An Active teaching staff member of the school (locked when in a transaction). */
const teacherOf = async (schoolId: number, staffId: number, t?: Transaction, field = 'staff_id') => {
  const staff = await MstStaff.findOne({
    where: { staff_id: staffId, school_id: schoolId },
    include: [{ model: MstUser, as: 'user', attributes: ['id', 'role_id'] }],
    transaction: t,
  });
  if (!staff) throw ApiError.notFound(`Staff ${staffId} not found in this school`);
  if (staff.status !== 'Active') throw badRequest([{ field, message: `${fullName(staff)} is not an active staff member` }]);
  const ids = await teachingRoleIds();
  if (![ids.teacher, ids.classTeacher].includes(staff.user?.role_id ?? -1)) {
    throw badRequest([{ field, message: `${fullName(staff)} is not a teacher: only teachers and class teachers can be class teachers` }]);
  }
  return staff;
};

/** The change log row. */
const logChange = (row: { school_id: number; academic_year_id: number; class_id: number; section_id: number | null }, action: ClassTeacherAction, oldId: number | null, newId: number | null, reason: string | null | undefined, actorId: number, t: Transaction) =>
  TrnClassTeacherChange.create({ ...row, action, old_staff_id: oldId, new_staff_id: newId, reason: reason ?? null, changed_by: actorId }, { transaction: t });

/**
 * After changes in the current year: each teacher's role follows whether they have a class, and the old
 * mst_staff columns hold their first class. Admin / principal roles are never touched.
 */
export const syncStaff = async (schoolId: number, staffIds: number[], t?: Transaction): Promise<void> => {
  const ids = [...new Set(staffIds)];
  if (!ids.length) return;
  const current = await MstAcademicYear.findOne({ where: { school_id: schoolId, is_current: true }, transaction: t });
  const roles = await teachingRoleIds();
  const slots = await slotsOf(schoolId, t);
  const order = new Map(slots.map((s, i) => [keyOf(s.class_id, s.section_id), i]));
  const rows = current
    ? await TrnClassTeacher.findAll({ where: { school_id: schoolId, academic_year_id: current.academic_year_id, staff_id: ids }, transaction: t })
    : [];
  for (const staffId of ids) {
    const staff = await MstStaff.findOne({ where: { staff_id: staffId, school_id: schoolId }, include: [{ model: MstUser, as: 'user', attributes: ['id', 'role_id'] }], transaction: t });
    if (!staff) continue;
    const mine = rows.filter((r) => r.staff_id === staffId).sort((a, b) => (order.get(keyOf(a.class_id, a.section_id)) ?? 1e6) - (order.get(keyOf(b.class_id, b.section_id)) ?? 1e6));
    const first = mine[0];
    if (staff.class_teacher_class_id !== (first?.class_id ?? null) || staff.class_teacher_section_id !== (first?.section_id ?? null)) {
      await staff.update({ class_teacher_class_id: first?.class_id ?? null, class_teacher_section_id: first?.section_id ?? null }, { transaction: t });
    }
    const roleId = staff.user?.role_id;
    if (roleId === roles.teacher && mine.length) await MstUser.update({ role_id: roles.classTeacher }, { where: { id: staff.user_id }, transaction: t });
    if (roleId === roles.classTeacher && !mine.length) await MstUser.update({ role_id: roles.teacher }, { where: { id: staff.user_id }, transaction: t });
  }
};

/** Whether this year is the school's current one (role sync only follows the current year). */
const isCurrent = (year: MstAcademicYear) => !!year.is_current;

const softWarning = async (schoolId: number, yearId: number, staff: MstStaff, t?: Transaction): Promise<string | null> => {
  const n = await TrnClassTeacher.count({ where: { school_id: schoolId, academic_year_id: yearId, staff_id: staff.staff_id }, transaction: t });
  return n > SOFT_LIMIT ? `${fullName(staff)} is now class teacher of ${n} classes` : null;
};

/** Another teacher already holds a slot: 409 listing them, unless replace is true. */
const takenError = (taken: { slot: Slot; holder: MstStaff }[]) =>
  ApiError.conflict(
    taken.length === 1 ? `${taken[0].slot.label} already has a class teacher` : 'Some classes already have a class teacher',
    taken.map(({ slot, holder }) => ({ field: `${slot.class_id}:${slot.section_id ?? ''}`, message: `${holder.first_name}${holder.last_name ? ` ${holder.last_name}` : ''} (${holder.employee_no}) is the class teacher of ${slot.label}. Send replace: true to replace them.` })),
  );

// ------------------------------------------------------------------ service

export const classTeacherService = {
  /** GET /getClassTeachers: every class / section of the year with its class teacher, and every teacher's classes. */
  async getClassTeachers(query: ClassTeacherYearQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { year, editable } = await yearOf(school.school_id, query.academic_year_id);
    const [slots, rows, roles] = await Promise.all([
      slotsOf(school.school_id),
      TrnClassTeacher.findAll({ where: { school_id: school.school_id, academic_year_id: year.academic_year_id } }),
      teachingRoleIds(),
    ]);
    const teachers = await MstStaff.findAll({
      where: { school_id: school.school_id, [Op.or]: [{ status: 'Active' }, { staff_id: rows.map((r) => r.staff_id) }] },
      include: [{ model: MstUser, as: 'user', attributes: ['id', 'role_id'], where: { role_id: [roles.teacher, roles.classTeacher] }, required: false }],
      order: [['first_name', 'ASC'], ['last_name', 'ASC']],
    });
    const staffById = new Map(teachers.map((s) => [s.staff_id, s]));
    const rowBySlot = new Map(rows.map((r) => [keyOf(r.class_id, r.section_id), r]));
    const labelOf = new Map(slots.map((s) => [keyOf(s.class_id, s.section_id), s.label]));
    const classes = slots.map((s) => {
      const r = rowBySlot.get(keyOf(s.class_id, s.section_id));
      const st = r ? staffById.get(r.staff_id) : undefined;
      return {
        ...s,
        teacher: r && st ? { staff_id: st.staff_id, name: fullName(st), employee_no: st.employee_no, status: st.status } : null,
        assigned_on: r?.assigned_on ?? null,
      };
    });
    const teacherList = teachers
      .filter((s) => s.user && (s.status === 'Active' || rows.some((r) => r.staff_id === s.staff_id)))
      .map((s) => {
        const mine = classes.filter((c) => c.teacher?.staff_id === s.staff_id);
        return {
          staff_id: s.staff_id,
          name: fullName(s),
          employee_no: s.employee_no,
          status: s.status,
          role: s.user?.role_id === roles.classTeacher ? ROLE_NAMES.CLASS_TEACHER : ROLE_NAMES.TEACHER,
          classes: mine.map((c) => ({ class_id: c.class_id, section_id: c.section_id, label: c.label })),
          over_limit: mine.length > SOFT_LIMIT,
        };
      });
    // rows for classes / sections that are no longer active (kept as history, shown apart)
    const inactive = rows.filter((r) => !labelOf.has(keyOf(r.class_id, r.section_id))).length;
    // the signed-in staff member's own classes this year (marks entry and the dashboard use it)
    const me = await MstStaff.findOne({ where: { school_id: school.school_id, user_id: actor.id }, attributes: ['staff_id'] });
    const myClasses = me ? classes.filter((c) => c.teacher?.staff_id === me.staff_id).map((c) => ({ class_id: c.class_id, section_id: c.section_id, label: c.label })) : [];
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name, is_current: year.is_current },
      editable,
      soft_limit: SOFT_LIMIT,
      summary: { classes: classes.length, assigned: classes.filter((c) => c.teacher).length, unassigned: classes.filter((c) => !c.teacher).length, inactive_rows: inactive },
      classes,
      teachers: teacherList,
      my_classes: myClasses,
    };
  },

  /** PUT /assignClassTeacher: one class (or section) gets this teacher; replace: true to take it from another. */
  async assignClassTeacher(input: AssignClassTeacherInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const y = await yearOf(school.school_id, input.academic_year_id, t);
      assertEditable(y);
      const [slot] = resolveSlots(await slotsOf(school.school_id, t), [input], () => 'body');
      const staff = await teacherOf(school.school_id, input.staff_id, t);
      const where = { school_id: school.school_id, academic_year_id: y.year.academic_year_id, class_id: slot.class_id, section_id: slot.section_id };
      const existing = await TrnClassTeacher.findOne({ where, transaction: t, lock: t.LOCK.UPDATE });
      if (existing?.staff_id === staff.staff_id) {
        return { class: slot.label, teacher: fullName(staff), action: 'Unchanged', warning: null as string | null };
      }
      let previous: MstStaff | null = null;
      if (existing) {
        previous = await MstStaff.findByPk(existing.staff_id, { transaction: t });
        if (!input.replace) throw takenError([{ slot, holder: previous as MstStaff }]);
        await existing.update({ staff_id: staff.staff_id, assigned_by: actor.id, assigned_on: new Date() }, { transaction: t });
      } else {
        await TrnClassTeacher.create({ ...where, staff_id: staff.staff_id, assigned_by: actor.id }, { transaction: t });
      }
      const action: ClassTeacherAction = existing ? 'Replaced' : 'Assigned';
      await logChange(where, action, existing?.staff_id ?? null, staff.staff_id, input.reason, actor.id, t);
      if (isCurrent(y.year)) await syncStaff(school.school_id, [staff.staff_id, ...(existing ? [existing.staff_id] : [])], t);
      return {
        class: slot.label,
        teacher: fullName(staff),
        action,
        replaced: previous ? fullName(previous) : null,
        warning: await softWarning(school.school_id, y.year.academic_year_id, staff, t),
      };
    });
  },

  /** DELETE /removeClassTeacher: the class (or section) has no class teacher any more. */
  async removeClassTeacher(input: RemoveClassTeacherInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const y = await yearOf(school.school_id, input.academic_year_id, t);
      assertEditable(y);
      const [slot] = resolveSlots(await slotsOf(school.school_id, t), [input], () => 'body');
      const where = { school_id: school.school_id, academic_year_id: y.year.academic_year_id, class_id: slot.class_id, section_id: slot.section_id };
      const existing = await TrnClassTeacher.findOne({ where, transaction: t, lock: t.LOCK.UPDATE });
      if (!existing) throw ApiError.notFound(`${slot.label} has no class teacher in ${y.year.year_name}`);
      const staff = await MstStaff.findByPk(existing.staff_id, { transaction: t });
      await existing.destroy({ transaction: t });
      await logChange(where, 'Removed', existing.staff_id, null, input.reason, actor.id, t);
      if (isCurrent(y.year)) await syncStaff(school.school_id, [existing.staff_id], t);
      return { class: slot.label, removed: staff ? fullName(staff) : null };
    });
  },

  /**
   * One teacher's whole list for a year (the By teacher view and the staff form). Classes held by another
   * teacher need replace: true. Also used inside the staff save / update transaction.
   */
  async setTeacherClasses(schoolId: number, staffId: number, refs: ClassRefInput[], opts: { yearId?: number; replace?: boolean; reason?: string | null; field?: string }, actorId: number, t: Transaction) {
    const y = await yearOf(schoolId, opts.yearId, t);
    assertEditable(y);
    const field = opts.field ?? 'classes';
    const wanted = resolveSlots(await slotsOf(schoolId, t), refs, (i) => `${field}.${i}`);
    const staff = wanted.length ? await teacherOf(schoolId, staffId, t, field) : await MstStaff.findOne({ where: { staff_id: staffId, school_id: schoolId }, transaction: t });
    if (!staff) throw ApiError.notFound(`Staff ${staffId} not found in this school`);
    const yearId = y.year.academic_year_id;
    const mine = await TrnClassTeacher.findAll({ where: { school_id: schoolId, academic_year_id: yearId, staff_id: staffId }, transaction: t, lock: t.LOCK.UPDATE });
    const wantedKeys = new Set(wanted.map((s) => keyOf(s.class_id, s.section_id)));
    const mineKeys = new Set(mine.map((r) => keyOf(r.class_id, r.section_id)));
    const toAdd = wanted.filter((s) => !mineKeys.has(keyOf(s.class_id, s.section_id)));
    const toRemove = mine.filter((r) => !wantedKeys.has(keyOf(r.class_id, r.section_id)));

    // held by others
    const held = toAdd.length
      ? await TrnClassTeacher.findAll({
          where: { school_id: schoolId, academic_year_id: yearId, [Op.or]: toAdd.map((s) => ({ class_id: s.class_id, section_id: s.section_id })) },
          transaction: t,
          lock: t.LOCK.UPDATE,
        })
      : [];
    if (held.length && !opts.replace) {
      const holders = await MstStaff.findAll({ where: { staff_id: held.map((h) => h.staff_id) }, transaction: t });
      throw takenError(held.map((h) => ({ slot: toAdd.find((s) => s.class_id === h.class_id && s.section_id === h.section_id) as Slot, holder: holders.find((x) => x.staff_id === h.staff_id) as MstStaff })));
    }
    const touched = [staffId];
    for (const r of toRemove) {
      const row = { school_id: schoolId, academic_year_id: yearId, class_id: r.class_id, section_id: r.section_id };
      await r.destroy({ transaction: t });
      await logChange(row, 'Removed', staffId, null, opts.reason, actorId, t);
    }
    for (const s of toAdd) {
      const row = { school_id: schoolId, academic_year_id: yearId, class_id: s.class_id, section_id: s.section_id };
      const other = held.find((h) => h.class_id === s.class_id && h.section_id === s.section_id);
      if (other) {
        touched.push(other.staff_id);
        await other.update({ staff_id: staffId, assigned_by: actorId, assigned_on: new Date() }, { transaction: t });
      } else {
        await TrnClassTeacher.create({ ...row, staff_id: staffId, assigned_by: actorId }, { transaction: t });
      }
      await logChange(row, other ? 'Replaced' : 'Assigned', other?.staff_id ?? null, staffId, opts.reason, actorId, t);
    }
    if (isCurrent(y.year)) await syncStaff(schoolId, touched, t);
    return {
      teacher: fullName(staff),
      academic_year: y.year.year_name,
      classes: wanted.map((s) => s.label),
      added: toAdd.map((s) => s.label),
      removed: toRemove.length,
      warning: wanted.length > SOFT_LIMIT ? `${fullName(staff)} is class teacher of ${wanted.length} classes` : null,
    };
  },

  /** PUT /saveTeacherClasses/:staff_id */
  async saveTeacherClasses(staffId: number, input: SaveTeacherClassesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction((t) =>
      classTeacherService.setTeacherClasses(school.school_id, staffId, input.classes, { yearId: input.academic_year_id, replace: input.replace, reason: input.reason }, actor.id, t),
    );
  },

  /**
   * POST /copyClassTeachers: last year's class teachers proposed for this year. mode "same": same class
   * ("2" keeps its teacher); "promoted": the teacher moves up with the class (last year's 2 -> this year's 3).
   * Only empty classes are filled and only active teachers are used. dry_run returns the proposal without saving.
   */
  async copyClassTeachers(input: CopyClassTeachersInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const run = async (t?: Transaction) => {
      const to = await yearOf(school.school_id, input.academic_year_id, t);
      assertEditable(to);
      const from = input.from_academic_year_id
        ? await academicYearService.resolve(school.school_id, input.from_academic_year_id, t, 'from_academic_year_id')
        : await MstAcademicYear.findOne({ where: { school_id: school.school_id, start_date: { [Op.lt]: to.year.start_date } }, order: [['start_date', 'DESC']], transaction: t });
      if (!from) throw ApiError.conflict(`There is no school year before ${to.year.year_name} to copy from`);
      if (from.academic_year_id === to.year.academic_year_id) throw badRequest([{ field: 'from_academic_year_id', message: 'Choose a different year to copy from' }]);
      const [slots, fromRows, toRows, roles] = await Promise.all([
        slotsOf(school.school_id, t),
        TrnClassTeacher.findAll({ where: { school_id: school.school_id, academic_year_id: from.academic_year_id }, include: [{ model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] }, { model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'] }], transaction: t }),
        TrnClassTeacher.findAll({ where: { school_id: school.school_id, academic_year_id: to.year.academic_year_id }, transaction: t }),
        teachingRoleIds(),
      ]);
      const filled = new Set(toRows.map((r) => keyOf(r.class_id, r.section_id)));
      const classOrder = [...new Set(slots.map((s) => s.class_id))];
      const staff = await MstStaff.findAll({ where: { staff_id: fromRows.map((r) => r.staff_id), status: 'Active' }, include: [{ model: MstUser, as: 'user', attributes: ['role_id'], where: { role_id: [roles.teacher, roles.classTeacher] } }], transaction: t });
      const active = new Map(staff.map((s) => [s.staff_id, s]));
      const proposals: { class_id: number; section_id: number | null; label: string; staff_id: number; teacher: string; from: string }[] = [];
      const skipped: { from: string; teacher: string | null; reason: string }[] = [];
      for (const r of fromRows) {
        const fromLabel = `${r.class?.class_name ?? r.class_id}${r.section ? `-${r.section.section_name}` : ''}`;
        const st = active.get(r.staff_id);
        if (!st) { skipped.push({ from: fromLabel, teacher: null, reason: 'teacher is no longer an active teacher' }); continue; }
        const classId = input.mode === 'promoted' ? classOrder[classOrder.indexOf(r.class_id) + 1] : r.class_id;
        if (!classId) { skipped.push({ from: fromLabel, teacher: fullName(st), reason: input.mode === 'promoted' ? 'no next class (the top class passed out)' : 'class is no longer active' }); continue; }
        // same section name in the target class, or the class itself when it has no sections
        const target = slots.find((s) => s.class_id === classId && (s.section_id === null || s.section_name === (r.section?.section_name ?? null)));
        if (!target) {
          const toName = `class ${slots.find((s) => s.class_id === classId)?.class_name ?? ''}`.trim();
          const reason = r.section
            ? `${toName} has no section ${r.section.section_name} this year: assign by hand`
            : slots.some((s) => s.class_id === classId) ? `${toName} has sections now: pick the section by hand` : 'class is no longer active';
          skipped.push({ from: fromLabel, teacher: fullName(st), reason });
          continue;
        }
        const key = keyOf(target.class_id, target.section_id);
        if (filled.has(key)) { skipped.push({ from: fromLabel, teacher: fullName(st), reason: `${target.label} already has a class teacher` }); continue; }
        filled.add(key);
        proposals.push({ class_id: target.class_id, section_id: target.section_id, label: target.label, staff_id: st.staff_id, teacher: fullName(st), from: fromLabel });
      }
      if (!input.dry_run && t) {
        for (const p of proposals) {
          const row = { school_id: school.school_id, academic_year_id: to.year.academic_year_id, class_id: p.class_id, section_id: p.section_id };
          await TrnClassTeacher.create({ ...row, staff_id: p.staff_id, assigned_by: actor.id }, { transaction: t });
          await logChange(row, 'Copied', null, p.staff_id, `From ${from.year_name} (${p.from})`, actor.id, t);
        }
        if (isCurrent(to.year)) await syncStaff(school.school_id, proposals.map((p) => p.staff_id), t);
      }
      return { from: from.year_name, to: to.year.year_name, mode: input.mode, saved: !input.dry_run, assignments: proposals, skipped };
    };
    return input.dry_run ? run() : sequelize.transaction((t) => run(t));
  },

  /** GET /getClassTeacherChanges: newest first. */
  async getClassTeacherChanges(query: ClassTeacherChangesQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { year } = await yearOf(school.school_id, query.academic_year_id);
    const where: Record<string, unknown> = { school_id: school.school_id, academic_year_id: year.academic_year_id };
    if (query.class_id) where.class_id = query.class_id;
    if (query.staff_id) Object.assign(where, { [Op.or]: [{ old_staff_id: query.staff_id }, { new_staff_id: query.staff_id }] });
    const rows = await TrnClassTeacherChange.findAll({ where, order: [['changed_on', 'DESC'], ['change_id', 'DESC']], limit: 200 });
    const staffIds = [...new Set(rows.flatMap((r) => [r.old_staff_id, r.new_staff_id]).filter((x): x is number => !!x))];
    const userIds = [...new Set(rows.map((r) => r.changed_by))];
    const [staff, users, slots] = await Promise.all([
      MstStaff.findAll({ where: { staff_id: staffIds }, attributes: ['staff_id', 'first_name', 'last_name'] }),
      MstUser.findAll({ where: { id: userIds }, attributes: ['id', 'name'] }),
      MstSchlClass.findAll({ where: { school_id: school.school_id }, include: [{ model: MstSchlClassSection, as: 'sections', required: false }] }),
    ]);
    const nameOf = (id: number | null) => {
      const s = staff.find((x) => x.staff_id === id);
      return s ? fullName(s) : null;
    };
    const labelOf = (classId: number, sectionId: number | null) => {
      const c = slots.find((x) => x.class_id === classId);
      const s = (c as unknown as { sections?: MstSchlClassSection[] })?.sections?.find((x) => x.section_id === sectionId);
      return `${c?.class_name ?? classId}${s ? `-${s.section_name}` : ''}`;
    };
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      changes: rows.map((r) => ({
        change_id: r.change_id,
        class_id: r.class_id,
        section_id: r.section_id,
        class: labelOf(r.class_id, r.section_id),
        action: r.action,
        old_teacher: nameOf(r.old_staff_id),
        new_teacher: nameOf(r.new_staff_id),
        reason: r.reason,
        changed_by: users.find((u) => u.id === r.changed_by)?.name ?? null,
        changed_on: r.changed_on,
      })),
    };
  },

  // ----------------------------------------------------------- for other modules

  /** Current-year classes of these staff members, as labels with ids, by staff id. */
  async classesByStaff(schoolId: number, staffIds: number[]) {
    const out = new Map<number, { class_id: number; class_name: string; section_id: number | null; section_name: string | null; label: string }[]>();
    if (!staffIds.length) return out;
    const current = await MstAcademicYear.findOne({ where: { school_id: schoolId, is_current: true } });
    if (!current) return out;
    const [rows, slots] = await Promise.all([
      TrnClassTeacher.findAll({ where: { school_id: schoolId, academic_year_id: current.academic_year_id, staff_id: staffIds } }),
      slotsOf(schoolId),
    ]);
    const order = new Map(slots.map((s, i) => [keyOf(s.class_id, s.section_id), i]));
    for (const r of rows.sort((a, b) => (order.get(keyOf(a.class_id, a.section_id)) ?? 1e6) - (order.get(keyOf(b.class_id, b.section_id)) ?? 1e6))) {
      const slot = slots.find((s) => s.class_id === r.class_id && s.section_id === r.section_id);
      if (!slot) continue;
      out.set(r.staff_id, [...(out.get(r.staff_id) ?? []), { class_id: slot.class_id, class_name: slot.class_name, section_id: slot.section_id, section_name: slot.section_name, label: slot.label }]);
    }
    return out;
  },

  /** The class teacher of a class / section in a year (default current), or null. */
  async teacherOfClass(schoolId: number, classId: number, sectionId: number | null, yearId?: number) {
    const year = yearId ?? (await MstAcademicYear.findOne({ where: { school_id: schoolId, is_current: true } }))?.academic_year_id;
    if (!year) return null;
    const row = await TrnClassTeacher.findOne({ where: { school_id: schoolId, academic_year_id: year, class_id: classId, section_id: sectionId }, include: [{ model: MstStaff, as: 'staff', attributes: ['staff_id', 'first_name', 'last_name', 'employee_no', 'phone_no', 'status'] }] });
    return row?.staff ?? null;
  },

  /** A staff member leaving (Inactive) or moving to a non-teaching role gives up their classes of current and later years. */
  async releaseAll(schoolId: number, staffId: number, reason: string, actorId: number, t: Transaction) {
    const today = todayInIndia();
    const years = await MstAcademicYear.findAll({ where: { school_id: schoolId, end_date: { [Op.gte]: today } }, transaction: t });
    if (!years.length) return 0;
    const rows = await TrnClassTeacher.findAll({ where: { school_id: schoolId, staff_id: staffId, academic_year_id: years.map((y) => y.academic_year_id) }, transaction: t, lock: t.LOCK.UPDATE });
    for (const r of rows) {
      await r.destroy({ transaction: t });
      await logChange({ school_id: schoolId, academic_year_id: r.academic_year_id, class_id: r.class_id, section_id: r.section_id }, 'Removed', staffId, null, reason, actorId, t);
    }
    await syncStaff(schoolId, [staffId], t);
    return rows.length;
  },

  /** After the current year changes, every teacher's role follows the new year's register. */
  async syncSchool(schoolId: number, t?: Transaction) {
    const staff = await MstStaff.findAll({ where: { school_id: schoolId }, attributes: ['staff_id'], transaction: t });
    await syncStaff(schoolId, staff.map((s) => s.staff_id), t);
  },

  /** The class teacher's own classes in a year: used to limit marks entry. */
  /** The classes / sections a login is class teacher of in a year. */
  async classesOfUser(schoolId: number, userId: number, yearId: number) {
    const staff = await MstStaff.findOne({ where: { school_id: schoolId, user_id: userId }, attributes: ['staff_id'] });
    if (!staff) return [];
    const rows = await TrnClassTeacher.findAll({ where: { school_id: schoolId, academic_year_id: yearId, staff_id: staff.staff_id }, include: [{ model: MstSchlClass, as: 'class', attributes: ['class_name'] }, { model: MstSchlClassSection, as: 'section', attributes: ['section_name'] }] });
    return rows.map((r) => ({ class_id: r.class_id, section_id: r.section_id ?? null, label: `${r.class?.class_name ?? r.class_id}${r.section ? `-${r.section.section_name}` : ''}` }));
  },

  async ownsClass(schoolId: number, userId: number, yearId: number, classId: number, sectionId: number | null) {
    const rows = await this.classesOfUser(schoolId, userId, yearId);
    return { owns: rows.some((r) => r.class_id === classId && r.section_id === (sectionId ?? null)), labels: rows.map((r) => r.label) };
  },
};
