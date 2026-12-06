import { sequelize, MstSchlClass, MstSchlClassSection } from '../models';
import { classRepository } from '../repositories/class.repository';
import { academicYearRepository } from '../repositories/academic-year.repository';
import { schoolRepository } from '../repositories/school.repository';
import { studentClassRepository } from '../repositories/student-class.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type { SchoolHeaders } from '../validators/student.validator';
import type {
  CreateClassesInput,
  CreateSectionsInput,
  GetSectionsQuery,
  ReorderClassesInput,
  UpdateClassInput,
  UpdateSectionInput,
} from '../validators/class.validator';
import { assertSchoolAccess } from './school-access.service';

const FORBIDDEN = 'You can only manage classes of your own school';

const toClass = (c: MstSchlClass) => ({
  class_id: c.class_id,
  school_id: c.school_id,
  class_name: c.class_name,
  class_order: c.class_order,
  status: c.status,
  created_on: c.created_on,
  modified_on: c.modified_on,
  created_at: c.created_at,
  modified_at: c.modified_at,
});

const toSection = (s: MstSchlClassSection) => ({
  section_id: s.section_id,
  class_id: s.class_id,
  ...(s.class ? { class_name: s.class.class_name } : {}),
  section_name: s.section_name,
  max_strength: s.max_strength,
  status: s.status,
  created_on: s.created_on,
  modified_on: s.modified_on,
  created_at: s.created_at,
  modified_at: s.modified_at,
});

/** 409 listing every name that is already used, at the position the client sent it. */
const duplicateNamesError = (
  kind: 'class' | 'section',
  field: string,
  sent: string[],
  existing: string[],
  single: boolean,
) => {
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  return ApiError.conflict(`${kind === 'class' ? 'Class' : 'Section'} already exists`, [
    ...sent
      .map((name, i) => ({ name, i }))
      .filter(({ name }) => taken.has(name.toLowerCase()))
      .map(({ name, i }) => ({
        field: single ? field : `${field}s.${i}`,
        message:
          kind === 'class'
            ? `Class "${name}" already exists in this school`
            : `Section "${name}" already exists in this class`,
      })),
  ]);
};

const classNotFound = (id: number) => ApiError.notFound(`Class ${id} not found`);
const sectionNotFound = (id: number) => ApiError.notFound(`Section ${id} not found`);

export const classService = {
  // ---------------------------------------------------------------- classes

  async createClasses(input: CreateClassesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    const single = input.names.length === 1;

    const created = await sequelize.transaction(async (t) => {
      // Row lock on the school: two requests adding the same name can't both pass the check.
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const existing = await classRepository.findActiveClassesNamed(school.school_id, input.names, t);
      if (existing.length > 0) {
        throw duplicateNamesError('class', 'class_name', input.names, existing.map((c) => c.class_name), single);
      }
      // New classes go after the existing ones, in the order sent (change it with PUT /reorderClasses).
      const lastOrder = await classRepository.maxClassOrder(school.school_id, t);
      return classRepository.createClasses(
        input.names.map((class_name, i) => ({
          school_id: school.school_id,
          class_name,
          class_order: lastOrder + i + 1,
          created_at: actor.id,
        })),
        t,
      );
    });

    return created.map(toClass);
  },

  async getClasses(headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    return (await classRepository.listActiveClasses(school.school_id)).map(toClass);
  },

  /**
   * Sets the order of the school's classes (promotion moves students to the next one). Every Active class must be
   * listed exactly once.
   */
  async reorderClasses(input: ReorderClassesInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const classes = await classRepository.listActiveClasses(school.school_id, t);
      const active = new Set(classes.map((c) => c.class_id));
      const sent = new Set(input.class_ids);
      const errors = [
        ...input.class_ids
          .map((id, i) => ({ id, i }))
          .filter(({ id }) => !active.has(id))
          .map(({ id, i }) => ({ field: `class_ids.${i}`, message: `Class ${id} is not an active class of this school` })),
        ...classes
          .filter((c) => !sent.has(c.class_id))
          .map((c) => ({ field: 'class_ids', message: `Class ${c.class_name} (${c.class_id}) is missing: list every active class` })),
      ];
      if (errors.length > 0) throw ApiError.badRequest('Validation failed', errors);
      await classRepository.setClassOrders(input.class_ids, actor.id, t);
      return (await classRepository.listActiveClasses(school.school_id, t)).map(toClass);
    });
  },

  /** Changes class_name only. */
  async updateClass(classId: number, input: UpdateClassInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);

    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const row = await classRepository.findActiveClass(classId, school.school_id, t);
      if (!row) throw classNotFound(classId);
      if (row.class_name === input.class_name) return { class: toClass(row), changed: false };

      const clash = await classRepository.findActiveClassesNamed(school.school_id, [input.class_name], t, classId);
      if (clash.length > 0) {
        throw duplicateNamesError('class', 'class_name', [input.class_name], [clash[0].class_name], true);
      }
      await row.update({ class_name: input.class_name, modified_at: actor.id }, { transaction: t });
      return { class: toClass(row), changed: true };
    });
  },

  /** Soft delete: the class and its Active sections become InActive. Refused while students study in it. */
  async deleteClass(classId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);

    return sequelize.transaction(async (t) => {
      // School lock: the same lock student placements take, so no student is placed in the class meanwhile.
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const row = await classRepository.findActiveClass(classId, school.school_id, t);
      if (!row) throw classNotFound(classId);
      const studying = await studentClassRepository.countStudyingInClass(classId, t);
      if (studying > 0) {
        throw ApiError.conflict(
          `Class ${row.class_name} has ${studying} studying student(s). Move or promote them before deleting the class`,
        );
      }
      await row.update({ status: 'InActive', modified_at: actor.id }, { transaction: t });
      const sectionsDeactivated = await classRepository.deactivateSectionsOfClass(classId, actor.id, t);
      return { class: toClass(row), sections_deactivated: sectionsDeactivated };
    });
  },

  // --------------------------------------------------------------- sections

  async createSections(input: CreateSectionsInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    const single = input.names.length === 1;

    const { cls, created } = await sequelize.transaction(async (t) => {
      // Row lock on the class: serialises section changes for it, and it can't be deleted meanwhile.
      const cls = await classRepository.findActiveClass(input.class_id, school.school_id, t);
      if (!cls) throw classNotFound(input.class_id);
      const existing = await classRepository.findActiveSectionsNamed(cls.class_id, input.names, t);
      if (existing.length > 0) {
        throw duplicateNamesError('section', 'section_name', input.names, existing.map((s) => s.section_name), single);
      }
      const created = await classRepository.createSections(
        input.names.map((section_name) => ({
          class_id: cls.class_id,
          section_name,
          max_strength: input.max_strength,
          created_at: actor.id,
        })),
        t,
      );
      return { cls, created };
    });

    return created.map((s) => ({ ...toSection(s), class_name: cls.class_name }));
  },

  async getSections(query: GetSectionsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);
    if (query.class_id !== undefined && !(await classRepository.findActiveClass(query.class_id, school.school_id))) {
      throw classNotFound(query.class_id);
    }
    return (await classRepository.listActiveSections(school.school_id, query.class_id)).map(toSection);
  },

  /** Changes section_name and / or max_strength (which can't go below the students studying in it now). */
  async updateSection(sectionId: number, input: UpdateSectionInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);

    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const found = await classRepository.findActiveSection(sectionId, school.school_id);
      if (!found) throw sectionNotFound(sectionId);
      // Lock the class first (same order as createSections), then re-read the section under it.
      const cls = await classRepository.findActiveClass(found.class_id, school.school_id, t);
      const row = cls ? await classRepository.findActiveSection(sectionId, school.school_id, t) : null;
      if (!cls || !row) throw sectionNotFound(sectionId);
      const nameChanged = input.section_name !== undefined && row.section_name !== input.section_name;
      const strengthChanged = input.max_strength !== undefined && row.max_strength !== input.max_strength;
      if (!nameChanged && !strengthChanged) return { section: toSection(row), changed: false };

      if (nameChanged) {
        const name = input.section_name as string;
        const clash = await classRepository.findActiveSectionsNamed(cls.class_id, [name], t, sectionId);
        if (clash.length > 0) throw duplicateNamesError('section', 'section_name', [name], [clash[0].section_name], true);
      }
      if (strengthChanged && input.max_strength !== null && input.max_strength !== undefined) {
        const year = await academicYearRepository.findCurrent(school.school_id, t);
        const studying = year ? await studentClassRepository.countStudyingInSection(year.academic_year_id, sectionId, t) : 0;
        if (input.max_strength < studying) {
          throw ApiError.badRequest('Validation failed', [
            { field: 'max_strength', message: `The section has ${studying} studying students: max_strength can't be lower` },
          ]);
        }
      }
      await row.update(
        {
          ...(nameChanged ? { section_name: input.section_name } : {}),
          ...(strengthChanged ? { max_strength: input.max_strength } : {}),
          modified_at: actor.id,
        },
        { transaction: t },
      );
      return { section: toSection(row), changed: true };
    });
  },

  /** Soft delete: the section becomes InActive. Refused while students study in it. */
  async deleteSection(sectionId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, FORBIDDEN);

    return sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const row = await classRepository.findActiveSection(sectionId, school.school_id, t);
      if (!row) throw sectionNotFound(sectionId);
      const studying = await studentClassRepository.countStudyingInSectionAnyYear(sectionId, t);
      if (studying > 0) {
        throw ApiError.conflict(
          `Section ${row.section_name} has ${studying} studying student(s). Move them to another section before deleting it`,
        );
      }
      await row.update({ status: 'InActive', modified_at: actor.id }, { transaction: t });
      return { section: toSection(row) };
    });
  },
};
