/**
 * Fee setup: heads, installments, class fee structures (incl. copy from another year), generating dues for a class,
 * optional fees for chosen students, and concessions. Every write locks the school row first.
 */
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstFeeHead,
  MstFeeInstallment,
  MstSchlClass,
  MstStudent,
  TrnFeeConcession,
  TrnFeeStructure,
  TrnFeeStructureItem,
  TrnStudentClass,
  TrnStudentFeeDue,
} from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type {
  ConcessionsQuery,
  CopyFeeStructuresInput,
  FeeStructureQuery,
  GenerateFeeDuesInput,
  OptionalFeeInput,
  ReasonInput,
  SaveConcessionInput,
  SaveFeeHeadInput,
  SaveFeeInstallmentInput,
  SaveFeeStructureInput,
  UpdateFeeHeadInput,
  UpdateFeeInstallmentInput,
  YearQuery,
} from '../validators/fee.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { applyConcessions, paise, syncStudentDues, toRupees } from './fee-core';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';

const access = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, 'You can only manage fees of your own school');
const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const lock = (schoolId: number, t: Transaction) => schoolRepository.findByIdForUpdate(schoolId, t);
const num = (v: unknown) => Number(v);

const headView = (h: MstFeeHead) => ({ fee_head_id: h.fee_head_id, head_name: h.head_name, head_type: h.head_type, status: h.status });
const installmentView = (i: MstFeeInstallment) => ({
  installment_id: i.installment_id,
  academic_year_id: i.academic_year_id,
  installment_name: i.installment_name,
  due_date: i.due_date,
  display_order: i.display_order,
  late_fee_type: i.late_fee_type,
  late_fee_amount: num(i.late_fee_amount),
  late_fee_cap: i.late_fee_cap === null ? null : num(i.late_fee_cap),
  grace_days: i.grace_days,
});
const concessionView = (c: TrnFeeConcession) => ({
  concession_id: c.concession_id,
  student_id: c.student_id,
  academic_year_id: c.academic_year_id,
  fee_head_id: c.fee_head_id,
  head_name: c.head?.head_name ?? 'All fee heads',
  concession_type: c.concession_type,
  mode: c.mode,
  value: num(c.value),
  reason: c.reason,
  status: c.status,
  revoke_reason: c.revoke_reason,
  created_by: c.created_by,
  created_on: c.created_on,
});

/** Students placed (not left) in a class in a year. */
const placedStudents = (schoolId: number, yearId: number, classId: number, t?: Transaction) =>
  TrnStudentClass.findAll({ where: { school_id: schoolId, academic_year_id: yearId, class_id: classId, status: { [Op.ne]: 'Left' } }, transaction: t });

export const feeSetupService = {
  // ---------------------------------------------------------------- heads

  async getFeeHeads(headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return (await MstFeeHead.findAll({ where: { school_id: school.school_id }, order: [['status', 'ASC'], ['head_name', 'ASC']] })).map(headView);
  },

  async saveFeeHead(input: SaveFeeHeadInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    try {
      const head = await MstFeeHead.create({ school_id: school.school_id, ...input, created_by: actor.id, updated_by: actor.id });
      return headView(head);
    } catch (e) {
      if (e instanceof UniqueConstraintError) throw ApiError.conflict('Fee head already exists', [{ field: 'head_name', message: `${input.head_name} already exists` }]);
      throw e;
    }
  },

  /** Name, type, status. An inactive head is no longer added to new dues (existing dues stay). */
  async updateFeeHead(id: number, input: UpdateFeeHeadInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const head = await MstFeeHead.findOne({ where: { fee_head_id: id, school_id: school.school_id } });
    if (!head) throw ApiError.notFound(`Fee head ${id} not found`);
    try {
      await head.update({ ...input, updated_by: actor.id });
    } catch (e) {
      if (e instanceof UniqueConstraintError) throw ApiError.conflict('Fee head already exists', [{ field: 'head_name', message: `${input.head_name} already exists` }]);
      throw e;
    }
    return headView(head);
  },

  // --------------------------------------------------------- installments

  async getFeeInstallments(query: YearQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const list = await MstFeeInstallment.findAll({ where: { academic_year_id: year.academic_year_id }, order: [['display_order', 'ASC'], ['due_date', 'ASC']] });
    return { academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name }, installments: list.map(installmentView) };
  },

  async saveFeeInstallment(input: SaveFeeInstallmentInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      if (input.due_date < year.start_date || input.due_date > year.end_date) {
        throw invalid([{ field: 'due_date', message: `due_date must be within ${year.year_name} (${year.start_date} to ${year.end_date})` }]);
      }
      const order = ((await MstFeeInstallment.max<number, MstFeeInstallment>('display_order', { where: { academic_year_id: year.academic_year_id }, transaction: t })) ?? 0) + 1;
      try {
        const row = await MstFeeInstallment.create(
          {
            school_id: school.school_id,
            academic_year_id: year.academic_year_id,
            installment_name: input.installment_name,
            due_date: input.due_date,
            display_order: order,
            late_fee_type: input.late_fee_type,
            late_fee_amount: input.late_fee_type === 'None' ? 0 : input.late_fee_amount,
            late_fee_cap: input.late_fee_type === 'PerDay' ? input.late_fee_cap : null,
            grace_days: input.grace_days,
            created_by: actor.id,
            updated_by: actor.id,
          },
          { transaction: t },
        );
        return installmentView(row);
      } catch (e) {
        if (e instanceof UniqueConstraintError) throw ApiError.conflict('Installment already exists', [{ field: 'installment_name', message: `${input.installment_name} already exists in ${year.year_name}` }]);
        throw e;
      }
    });
  },

  /** A new due date also moves the due date of dues not paid yet. */
  async updateFeeInstallment(id: number, input: UpdateFeeInstallmentInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const row = await MstFeeInstallment.findOne({ where: { installment_id: id, school_id: school.school_id }, transaction: t });
      if (!row) throw ApiError.notFound(`Installment ${id} not found`);
      const year = (await MstAcademicYear.findByPk(row.academic_year_id, { transaction: t })) as MstAcademicYear;
      if (input.due_date && (input.due_date < year.start_date || input.due_date > year.end_date)) {
        throw invalid([{ field: 'due_date', message: `due_date must be within ${year.year_name}` }]);
      }
      const type = input.late_fee_type ?? row.late_fee_type;
      try {
        await row.update(
          {
            ...input,
            ...(type === 'None' ? { late_fee_amount: 0, late_fee_cap: null } : {}),
            ...(type === 'Flat' ? { late_fee_cap: null } : {}),
            updated_by: actor.id,
          },
          { transaction: t },
        );
      } catch (e) {
        if (e instanceof UniqueConstraintError) throw ApiError.conflict('Installment already exists', [{ field: 'installment_name', message: 'Another installment has this name' }]);
        throw e;
      }
      let duesMoved = 0;
      if (input.due_date) {
        const [n] = await TrnStudentFeeDue.update(
          { due_date: input.due_date, updated_by: actor.id },
          { where: { installment_id: id, status: ['Due', 'Waived'], paid_amount: 0 }, transaction: t },
        );
        duesMoved = n;
      }
      return { installment: installmentView(row), dues_moved: duesMoved };
    });
  },

  async deleteFeeInstallment(id: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const row = await MstFeeInstallment.findOne({ where: { installment_id: id, school_id: school.school_id }, transaction: t });
      if (!row) throw ApiError.notFound(`Installment ${id} not found`);
      const [items, dues] = await Promise.all([
        TrnFeeStructureItem.count({ where: { installment_id: id }, transaction: t }),
        TrnStudentFeeDue.count({ where: { installment_id: id }, transaction: t }),
      ]);
      if (items + dues > 0) throw ApiError.conflict(`${row.installment_name} is used by fee structures or student dues: remove it from the structures first`);
      await row.destroy({ transaction: t });
      return { installment_id: id, deleted: true };
    });
  },

  // ------------------------------------------------------------ structures

  /** Every class with its structure total for the year (per student, without optional heads). */
  async getFeeStructures(query: YearQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const [classes, structures] = await Promise.all([
      MstSchlClass.findAll({ where: { school_id: school.school_id, status: 'Active' }, order: [['class_order', 'ASC'], ['class_id', 'ASC']] }),
      TrnFeeStructure.findAll({
        where: { academic_year_id: year.academic_year_id },
        include: [{ model: TrnFeeStructureItem, as: 'items', include: [{ model: MstFeeHead, as: 'head', attributes: ['head_type'] }] }],
      }),
    ]);
    const byClass = new Map(structures.map((s) => [s.class_id, s]));
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      classes: classes.map((c) => {
        const s = byClass.get(c.class_id);
        const total = (type: string) => toRupees((s?.items ?? []).filter((i) => i.head?.head_type === type).reduce((sum, i) => sum + paise(i.amount), 0));
        return {
          class_id: c.class_id,
          class_name: c.class_name,
          structure_id: s?.structure_id ?? null,
          items: s?.items?.length ?? 0,
          recurring_total: total('Recurring'),
          one_time_total: total('One-time'),
          optional_total: total('Optional'),
        };
      }),
    };
  },

  async getFeeStructure(query: FeeStructureQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const cls = await MstSchlClass.findOne({ where: { class_id: query.class_id, school_id: school.school_id } });
    if (!cls) throw ApiError.notFound(`Class ${query.class_id} not found`);
    const [structure, heads, installments] = await Promise.all([
      TrnFeeStructure.findOne({ where: { academic_year_id: year.academic_year_id, class_id: cls.class_id }, include: [{ model: TrnFeeStructureItem, as: 'items' }] }),
      MstFeeHead.findAll({ where: { school_id: school.school_id }, order: [['head_name', 'ASC']] }),
      MstFeeInstallment.findAll({ where: { academic_year_id: year.academic_year_id }, order: [['display_order', 'ASC']] }),
    ]);
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      class: { class_id: cls.class_id, class_name: cls.class_name },
      structure_id: structure?.structure_id ?? null,
      heads: heads.map(headView),
      installments: installments.map(installmentView),
      items: (structure?.items ?? []).map((i) => ({ fee_head_id: i.fee_head_id, installment_id: i.installment_id, amount: num(i.amount) })),
    };
  },

  /**
   * Replaces the structure of a class for a year (amount 0 / missing = not charged). Existing student dues are not
   * changed here: use generateFeeDues to apply the new amounts to dues that have no payment yet.
   */
  async saveFeeStructure(input: SaveFeeStructureInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const cls = await MstSchlClass.findOne({ where: { class_id: input.class_id, school_id: school.school_id, status: 'Active' }, transaction: t });
      if (!cls) throw invalid([{ field: 'class_id', message: `Class ${input.class_id} is not an active class of this school` }]);
      const items = input.items.filter((i) => i.amount > 0);
      const [heads, installments] = await Promise.all([
        MstFeeHead.findAll({ where: { school_id: school.school_id, fee_head_id: [...new Set(items.map((i) => i.fee_head_id))] }, transaction: t }),
        MstFeeInstallment.findAll({ where: { academic_year_id: year.academic_year_id, installment_id: [...new Set(items.map((i) => i.installment_id))] }, transaction: t }),
      ]);
      const headIds = new Set(heads.map((h) => h.fee_head_id));
      const instIds = new Set(installments.map((i) => i.installment_id));
      const errors: FieldError[] = [];
      input.items.forEach((it, i) => {
        if (it.amount <= 0) return;
        if (!headIds.has(it.fee_head_id)) errors.push({ field: `items.${i}.fee_head_id`, message: `Fee head ${it.fee_head_id} not found in this school` });
        if (!instIds.has(it.installment_id)) errors.push({ field: `items.${i}.installment_id`, message: `Installment ${it.installment_id} is not an installment of ${year.year_name}` });
      });
      if (errors.length) throw invalid(errors);

      let structure = await TrnFeeStructure.findOne({ where: { academic_year_id: year.academic_year_id, class_id: cls.class_id }, transaction: t });
      if (!structure) {
        structure = await TrnFeeStructure.create(
          { school_id: school.school_id, academic_year_id: year.academic_year_id, class_id: cls.class_id, created_by: actor.id, updated_by: actor.id },
          { transaction: t },
        );
      } else {
        await structure.update({ updated_by: actor.id }, { transaction: t });
      }
      await TrnFeeStructureItem.destroy({ where: { structure_id: structure.structure_id }, transaction: t });
      await TrnFeeStructureItem.bulkCreate(items.map((i) => ({ structure_id: structure!.structure_id, ...i })), { transaction: t });
      const students = await TrnStudentClass.count({ where: { school_id: school.school_id, academic_year_id: year.academic_year_id, class_id: cls.class_id, status: { [Op.ne]: 'Left' } }, transaction: t });
      return {
        structure_id: structure.structure_id,
        class: { class_id: cls.class_id, class_name: cls.class_name },
        academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
        items: items.length,
        students_in_class: students,
        next_step: students > 0 ? `Apply it to the ${students} student(s) of the class with POST /generateFeeDues` : null,
      };
    });
  },

  /** Copies every class's structure from one year to another, matching installments by name. Classes that already have one are skipped. */
  async copyFeeStructures(input: CopyFeeStructuresInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const from = await academicYearService.resolve(school.school_id, input.from_academic_year_id, t, 'from_academic_year_id');
      const to = await academicYearService.resolve(school.school_id, input.to_academic_year_id, t, 'to_academic_year_id');
      const [sources, fromInst, toInst, existing] = await Promise.all([
        TrnFeeStructure.findAll({ where: { academic_year_id: from.academic_year_id }, include: [{ model: TrnFeeStructureItem, as: 'items' }], transaction: t }),
        MstFeeInstallment.findAll({ where: { academic_year_id: from.academic_year_id }, transaction: t }),
        MstFeeInstallment.findAll({ where: { academic_year_id: to.academic_year_id }, transaction: t }),
        TrnFeeStructure.findAll({ where: { academic_year_id: to.academic_year_id }, transaction: t }),
      ]);
      if (sources.length === 0) throw ApiError.notFound(`No fee structures in ${from.year_name}`);
      const toByName = new Map(toInst.map((i) => [i.installment_name.toLowerCase(), i.installment_id]));
      const missing = fromInst.filter((i) => !toByName.has(i.installment_name.toLowerCase())).map((i) => i.installment_name);
      if (missing.length) {
        throw invalid([{ field: 'to_academic_year_id', message: `Create these installments in ${to.year_name} first (same names): ${missing.join(', ')}` }]);
      }
      const fromName = new Map(fromInst.map((i) => [i.installment_id, i.installment_name.toLowerCase()]));
      const done = new Set(existing.map((s) => s.class_id));
      let copied = 0;
      for (const s of sources) {
        if (done.has(s.class_id)) continue;
        const created = await TrnFeeStructure.create({ school_id: school.school_id, academic_year_id: to.academic_year_id, class_id: s.class_id, created_by: actor.id, updated_by: actor.id }, { transaction: t });
        await TrnFeeStructureItem.bulkCreate(
          (s.items ?? []).map((i) => ({ structure_id: created.structure_id, fee_head_id: i.fee_head_id, installment_id: toByName.get(fromName.get(i.installment_id) as string) as number, amount: i.amount })),
          { transaction: t },
        );
        copied += 1;
      }
      return { from: from.year_name, to: to.year_name, copied, skipped: sources.length - copied };
    });
  },

  /** Brings the dues of every student of the class in line with its structure (see syncStudentDues). */
  async generateFeeDues(input: GenerateFeeDuesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const cls = await MstSchlClass.findOne({ where: { class_id: input.class_id, school_id: school.school_id }, transaction: t });
      if (!cls) throw ApiError.notFound(`Class ${input.class_id} not found`);
      if (!(await TrnFeeStructure.count({ where: { academic_year_id: year.academic_year_id, class_id: cls.class_id }, transaction: t }))) {
        throw ApiError.conflict(`Class ${cls.class_name} has no fee structure for ${year.year_name}`);
      }
      const students = await placedStudents(school.school_id, year.academic_year_id, cls.class_id, t);
      const total = { students: students.length, created: 0, updated: 0, cancelled: 0 };
      for (const st of students) {
        const r = await syncStudentDues(school.school_id, st.student_id, year.academic_year_id, actor.id, t, todayInIndia());
        total.created += r.created;
        total.updated += r.updated;
        total.cancelled += r.cancelled;
      }
      return { class: { class_id: cls.class_id, class_name: cls.class_name }, academic_year: year.year_name, ...total };
    });
  },

  // --------------------------------------------------------- optional fees

  /** Adds an Optional head (e.g. Transport) to students, with the amounts of each student's class structure. */
  async assignOptionalFee(input: OptionalFeeInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const head = await MstFeeHead.findOne({ where: { fee_head_id: input.fee_head_id, school_id: school.school_id }, transaction: t });
      if (!head || head.head_type !== 'Optional' || head.status !== 'Active') throw invalid([{ field: 'fee_head_id', message: 'Pick an active fee head of type Optional' }]);
      const placements = await TrnStudentClass.findAll({ where: { school_id: school.school_id, academic_year_id: year.academic_year_id, student_id: input.student_ids }, transaction: t });
      const byStudent = new Map(placements.map((p) => [p.student_id, p]));
      const errors: FieldError[] = [];
      let added = 0;
      for (const [i, studentId] of input.student_ids.entries()) {
        const p = byStudent.get(studentId);
        if (!p || p.status === 'Left') {
          errors.push({ field: `student_ids.${i}`, message: `Student ${studentId} has no class in ${year.year_name}` });
          continue;
        }
        const structure = await TrnFeeStructure.findOne({ where: { academic_year_id: year.academic_year_id, class_id: p.class_id }, transaction: t });
        const items = structure
          ? await TrnFeeStructureItem.findAll({
              where: { structure_id: structure.structure_id, fee_head_id: head.fee_head_id },
              include: [{ model: MstFeeInstallment, as: 'installment' }],
              transaction: t,
            })
          : [];
        if (items.length === 0) {
          errors.push({ field: `student_ids.${i}`, message: `${head.head_name} has no amount in the fee structure of student ${studentId}'s class` });
          continue;
        }
        for (const it of items) {
          const existing = await TrnStudentFeeDue.findOne({ where: { student_id: studentId, academic_year_id: year.academic_year_id, fee_head_id: head.fee_head_id, installment_id: it.installment_id }, transaction: t });
          if (existing && existing.status !== 'Cancelled') continue;
          const values = { class_id: p.class_id, amount: it.amount, net_amount: it.amount, concession_amount: 0, due_date: it.installment?.due_date as string, status: 'Due' as const, source: 'Optional' as const, updated_by: actor.id };
          if (existing) await existing.update(values, { transaction: t });
          else await TrnStudentFeeDue.create({ school_id: school.school_id, academic_year_id: year.academic_year_id, student_id: studentId, fee_head_id: head.fee_head_id, installment_id: it.installment_id, ...values, created_by: actor.id }, { transaction: t });
          added += 1;
        }
        await applyConcessions(studentId, year.academic_year_id, actor.id, t);
      }
      if (errors.length) throw invalid(errors);
      return { fee_head: head.head_name, students: input.student_ids.length, dues_added: added };
    });
  },

  /** Removes an Optional head from students: dues without payment are cancelled; paid ones stay. */
  async removeOptionalFee(input: OptionalFeeInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const dues = await TrnStudentFeeDue.findAll({
        where: { school_id: school.school_id, academic_year_id: year.academic_year_id, fee_head_id: input.fee_head_id, student_id: input.student_ids, status: { [Op.ne]: 'Cancelled' } },
        transaction: t,
      });
      let cancelled = 0;
      let kept = 0;
      for (const d of dues) {
        if (paise(d.paid_amount) > 0 || paise(d.late_fee_paid) > 0) {
          kept += 1;
          continue;
        }
        await d.update({ status: 'Cancelled', updated_by: actor.id }, { transaction: t });
        cancelled += 1;
      }
      return { cancelled, kept_paid: kept };
    });
  },

  // ----------------------------------------------------------- concessions

  async getConcessions(query: ConcessionsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const rows = await TrnFeeConcession.findAll({
      where: { school_id: school.school_id, academic_year_id: year.academic_year_id, ...(query.student_id ? { student_id: query.student_id } : {}) },
      include: [
        { model: MstFeeHead, as: 'head', attributes: ['head_name'] },
      ],
      order: [['created_on', 'DESC']],
    });
    const students = new Map(
      (await MstStudent.findAll({ where: { id: [...new Set(rows.map((r) => r.student_id))] }, attributes: ['id', 'first_name', 'st_registration_no'] })).map((s) => [s.id, s]),
    );
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      concessions: rows.map((r) => ({ ...concessionView(r), student_name: students.get(r.student_id)?.first_name ?? null, st_registration_no: students.get(r.student_id)?.st_registration_no ?? null })),
    };
  },

  /** A discount for a student in a year; applied at once to dues with no payment yet. */
  async saveConcession(input: SaveConcessionInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const student = await MstStudent.findOne({ where: { id: input.student_id, school_id: school.school_id }, transaction: t });
      if (!student) throw ApiError.notFound(`Student ${input.student_id} not found`);
      if (input.fee_head_id && !(await MstFeeHead.count({ where: { fee_head_id: input.fee_head_id, school_id: school.school_id }, transaction: t }))) {
        throw invalid([{ field: 'fee_head_id', message: `Fee head ${input.fee_head_id} not found` }]);
      }
      const row = await TrnFeeConcession.create(
        {
          school_id: school.school_id,
          academic_year_id: year.academic_year_id,
          student_id: student.id,
          fee_head_id: input.fee_head_id ?? null,
          concession_type: input.concession_type,
          mode: input.mode,
          value: input.value,
          reason: input.reason,
          created_by: actor.id,
          updated_by: actor.id,
        },
        { transaction: t },
      );
      const duesChanged = await applyConcessions(student.id, year.academic_year_id, actor.id, t);
      await row.reload({ include: [{ model: MstFeeHead, as: 'head', attributes: ['head_name'] }], transaction: t });
      return { concession: concessionView(row), dues_changed: duesChanged };
    });
  },

  async revokeConcession(id: number, input: ReasonInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    return sequelize.transaction(async (t) => {
      await lock(school.school_id, t);
      const row = await TrnFeeConcession.findOne({ where: { concession_id: id, school_id: school.school_id }, transaction: t });
      if (!row) throw ApiError.notFound(`Concession ${id} not found`);
      if (row.status === 'Revoked') throw ApiError.conflict('This concession is already revoked');
      await row.update({ status: 'Revoked', revoke_reason: input.reason, updated_by: actor.id }, { transaction: t });
      const duesChanged = await applyConcessions(row.student_id, row.academic_year_id, actor.id, t);
      return { concession_id: id, status: 'Revoked', dues_changed: duesChanged };
    });
  },
};

