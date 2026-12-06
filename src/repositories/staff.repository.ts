import { Op, Transaction, WhereOptions } from 'sequelize';
import {
  sequelize,
  MstCity,
  MstDepartment,
  MstDistrict,
  MstRole,
  MstSchlClass,
  MstSchlClassSection,
  MstSchoolSubject,
  MstStaff,
  MstStaffAttributes,
  MstStaffCreationAttributes,
  MstStaffStatus,
  MstStaffSubjectMapping,
  MstState,
  MstTeacherRole,
  MstUser,
} from '../models';

export interface StaffListFilter {
  schoolId: number;
  page: number;
  limit: number;
  search?: string;
  roleId?: number;
  departmentId?: number;
  classId?: number;
  status?: MstStaffStatus;
}

export interface MappingRow {
  class_id: number;
  section_id: number | null;
  subject_id: number;
}

/** Makes % and _ in user input match literally inside LIKE. */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Everything shown for a staff member: login + role, department, designation, class teacher class, location. */
const detailIncludes = () => [
  {
    model: MstUser,
    as: 'user',
    attributes: ['id', 'user_id', 'role_id', 'status', 'isemailsent', 'lastlogin'],
    include: [{ model: MstRole, as: 'role', attributes: ['role_id', 'role_name'] }],
  },
  { model: MstDepartment, as: 'department', attributes: ['department_id', 'department_name'] },
  { model: MstTeacherRole, as: 'designation', attributes: ['teacher_role_id', 'teacher_role_name'] },
  { model: MstSchlClass, as: 'classTeacherClass', attributes: ['class_id', 'class_name'] },
  { model: MstSchlClassSection, as: 'classTeacherSection', attributes: ['section_id', 'section_name'] },
  { model: MstState, as: 'state', attributes: ['state_name'] },
  { model: MstDistrict, as: 'district', attributes: ['district_name'] },
  { model: MstCity, as: 'city', attributes: ['city_name'] },
];

export const staffRepository = {
  create(data: MstStaffCreationAttributes, transaction?: Transaction): Promise<MstStaff> {
    return MstStaff.create(data, { transaction });
  },

  /** The staff row, only if it belongs to the school. Locks the row when a transaction is given. */
  findInSchool(staffId: number, schoolId: number, transaction?: Transaction): Promise<MstStaff | null> {
    return MstStaff.findOne({
      where: { staff_id: staffId, school_id: schoolId },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** The staff row of the school with login, role, names of the linked records and subject mappings. */
  async findDetailsInSchool(staffId: number, schoolId: number, transaction?: Transaction): Promise<MstStaff | null> {
    const staff = await MstStaff.findOne({
      where: { staff_id: staffId, school_id: schoolId },
      include: detailIncludes(),
      transaction,
    });
    if (staff) staff.subjectMappings = (await staffRepository.mappingsOf([staff.staff_id], transaction)).get(staff.staff_id) ?? [];
    return staff;
  },

  /** One page of a school's staff, newest first, each with its subject mappings. */
  async findPageBySchool(filter: StaffListFilter): Promise<{ rows: MstStaff[]; count: number }> {
    const and: WhereOptions<MstStaffAttributes>[] = [{ school_id: filter.schoolId }];
    if (filter.status) and.push({ status: filter.status });
    if (filter.departmentId) and.push({ department_id: filter.departmentId });
    if (filter.roleId) and.push({ '$user.role_id$': filter.roleId } as WhereOptions<MstStaffAttributes>);
    if (filter.classId) {
      and.push({
        [Op.or]: [
          {
            staff_id: {
              [Op.in]: sequelize.literal(
                `(SELECT ct.staff_id FROM trn_class_teachers ct JOIN mst_academic_years y ON y.academic_year_id = ct.academic_year_id AND y.is_current = 1 WHERE ct.class_id = ${sequelize.escape(filter.classId)})`,
              ),
            },
          },
          {
            staff_id: {
              [Op.in]: sequelize.literal(
                `(SELECT staff_id FROM mst_staff_subject_mappings WHERE class_id = ${sequelize.escape(filter.classId)})`,
              ),
            },
          },
        ],
      });
    }
    if (filter.search) {
      const like = { [Op.like]: `%${escapeLike(filter.search)}%` };
      and.push({
        [Op.or]: [{ first_name: like }, { last_name: like }, { employee_no: like }, { phone_no: like }, { email_id: like }],
      });
    }

    const { rows, count } = await MstStaff.findAndCountAll({
      where: { [Op.and]: and },
      include: detailIncludes(),
      order: [
        ['created_on', 'DESC'],
        ['staff_id', 'DESC'],
      ],
      limit: filter.limit,
      offset: (filter.page - 1) * filter.limit,
      distinct: true,
    });
    const mappings = await staffRepository.mappingsOf(rows.map((r) => r.staff_id));
    rows.forEach((row) => {
      row.subjectMappings = mappings.get(row.staff_id) ?? [];
    });
    return { rows, count };
  },

  /** Subject mappings (with class, section and subject names) of these staff, by staff_id. */
  async mappingsOf(staffIds: number[], transaction?: Transaction): Promise<Map<number, MstStaffSubjectMapping[]>> {
    const byStaff = new Map<number, MstStaffSubjectMapping[]>();
    if (staffIds.length === 0) return byStaff;
    const rows = await MstStaffSubjectMapping.findAll({
      where: { staff_id: staffIds },
      include: [
        { model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] },
        { model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'] },
        { model: MstSchoolSubject, as: 'subject', attributes: ['subject_id', 'subject_name', 'subject_code'] },
      ],
      order: [
        ['class_id', 'ASC'],
        ['section_id', 'ASC'],
        ['subject_id', 'ASC'],
      ],
      transaction,
    });
    for (const row of rows) byStaff.set(row.staff_id, [...(byStaff.get(row.staff_id) ?? []), row]);
    return byStaff;
  },

  /** Replaces all subject mappings of a staff member. */
  async replaceMappings(
    staffId: number,
    schoolId: number,
    mappings: MappingRow[],
    actorId: number,
    transaction: Transaction,
  ): Promise<void> {
    await MstStaffSubjectMapping.destroy({ where: { staff_id: staffId }, transaction });
    if (mappings.length === 0) return;
    await MstStaffSubjectMapping.bulkCreate(
      mappings.map((m) => ({ ...m, staff_id: staffId, school_id: schoolId, created_by: actorId })),
      { transaction },
    );
  },

  /** Is `value` in `field` (aadhar_no / email_id) used by another staff member (not `exceptId`) of the school? */
  async valueUsedByOther(
    schoolId: number,
    field: 'aadhar_no' | 'email_id',
    value: string,
    exceptId?: number,
    transaction?: Transaction,
  ): Promise<boolean> {
    const count = await MstStaff.count({
      where: {
        school_id: schoolId,
        [field]: value,
        ...(exceptId !== undefined ? { staff_id: { [Op.ne]: exceptId } } : {}),
      },
      transaction,
    });
    return count > 0;
  },

  /** Which of these values (aadhar_no / email_id) already belong to a staff member of the school. */
  async existingValues(schoolId: number, field: 'aadhar_no' | 'email_id', values: string[]): Promise<Set<string>> {
    if (values.length === 0) return new Set();
    const rows = await MstStaff.findAll({ where: { school_id: schoolId, [field]: values }, attributes: [field] });
    return new Set(rows.map((row) => String(row.get(field)).toLowerCase()));
  },

  // ------------------------------------------------- linked records of the school

  /** Active departments of the school among these ids. */
  activeDepartments(schoolId: number, ids: number[]): Promise<MstDepartment[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return MstDepartment.findAll({ where: { school_id: schoolId, status: 'A', department_id: ids } });
  },

  activeDesignations(schoolId: number, ids: number[]): Promise<MstTeacherRole[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return MstTeacherRole.findAll({ where: { school_id: schoolId, status: 'A', teacher_role_id: ids } });
  },

  /** Active departments / designations of the school by name (case-insensitive under the collation). */
  activeDepartmentsNamed(schoolId: number, names: string[]): Promise<MstDepartment[]> {
    if (names.length === 0) return Promise.resolve([]);
    return MstDepartment.findAll({ where: { school_id: schoolId, status: 'A', department_name: names } });
  },

  activeDesignationsNamed(schoolId: number, names: string[]): Promise<MstTeacherRole[]> {
    if (names.length === 0) return Promise.resolve([]);
    return MstTeacherRole.findAll({ where: { school_id: schoolId, status: 'A', teacher_role_name: names } });
  },

  activeClasses(schoolId: number, ids: number[]): Promise<MstSchlClass[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return MstSchlClass.findAll({ where: { school_id: schoolId, status: 'Active', class_id: ids } });
  },

  /** Active sections among these ids (the caller checks each belongs to the right class). */
  activeSections(ids: number[]): Promise<MstSchlClassSection[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return MstSchlClassSection.findAll({ where: { status: 'Active', section_id: ids } });
  },

  /** Active sections of one class. */
  activeSectionsOfClass(classId: number): Promise<MstSchlClassSection[]> {
    return MstSchlClassSection.findAll({ where: { status: 'Active', class_id: classId }, attributes: ['section_id'] });
  },

  activeSubjects(schoolId: number, ids: number[]): Promise<MstSchoolSubject[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return MstSchoolSubject.findAll({ where: { school_id: schoolId, status: 'A', subject_id: ids } });
  },
};
