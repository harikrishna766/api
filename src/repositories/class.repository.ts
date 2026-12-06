import { Op, Transaction } from 'sequelize';
import {
  sequelize,
  MstSchlClass,
  MstSchlClassCreationAttributes,
  MstSchlClassSection,
  MstSchlClassSectionCreationAttributes,
} from '../models';

/** Case-insensitive match (the tables use a *_ci collation, so `=` already ignores case). */
const namesIn = (names: string[]) => ({ [Op.in]: names });

export const classRepository = {
  // ---------------------------------------------------------------- classes

  /** Active classes of a school in class_order (LKG, UKG, 1, 2, ...); created order breaks ties. */
  listActiveClasses(schoolId: number, transaction?: Transaction): Promise<MstSchlClass[]> {
    return MstSchlClass.findAll({
      where: { school_id: schoolId, status: 'Active' },
      order: [
        ['class_order', 'ASC'],
        ['class_id', 'ASC'],
      ],
      transaction,
    });
  },

  /** Highest class_order of the school's Active classes, 0 if none. */
  async maxClassOrder(schoolId: number, transaction?: Transaction): Promise<number> {
    const max = await MstSchlClass.max<number | null, MstSchlClass>('class_order', {
      where: { school_id: schoolId, status: 'Active' },
      transaction,
    });
    return Number(max ?? 0);
  },

  /** The Active class right after `classOrder` in the school, null if it is the last one. */
  findNextClass(schoolId: number, classOrder: number, transaction?: Transaction): Promise<MstSchlClass | null> {
    return MstSchlClass.findOne({
      where: { school_id: schoolId, status: 'Active', class_order: { [Op.gt]: classOrder } },
      order: [
        ['class_order', 'ASC'],
        ['class_id', 'ASC'],
      ],
      transaction,
    });
  },

  /** Sets class_order = position + 1 for each class id, in one statement. */
  async setClassOrders(classIds: number[], actorId: number, transaction: Transaction): Promise<void> {
    if (classIds.length === 0) return;
    await MstSchlClass.update(
      {
        class_order: sequelize.literal(
          `CASE class_id ${classIds.map((id, i) => `WHEN ${Number(id)} THEN ${i + 1}`).join(' ')} END`,
        ) as unknown as number,
        modified_at: actorId,
      },
      { where: { class_id: classIds }, transaction },
    );
  },

  /** An Active class of this school. Locks the row when a transaction is given. */
  findActiveClass(classId: number, schoolId: number, transaction?: Transaction): Promise<MstSchlClass | null> {
    return MstSchlClass.findOne({
      where: { class_id: classId, school_id: schoolId, status: 'Active' },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** Active classes of the school that already use one of `names` (optionally ignoring one class). */
  findActiveClassesNamed(
    schoolId: number,
    names: string[],
    transaction?: Transaction,
    exceptClassId?: number,
  ): Promise<MstSchlClass[]> {
    return MstSchlClass.findAll({
      where: {
        school_id: schoolId,
        status: 'Active',
        class_name: namesIn(names),
        ...(exceptClassId ? { class_id: { [Op.ne]: exceptClassId } } : {}),
      },
      attributes: ['class_id', 'class_name'],
      transaction,
    });
  },

  createClasses(rows: MstSchlClassCreationAttributes[], transaction: Transaction): Promise<MstSchlClass[]> {
    return MstSchlClass.bulkCreate(rows, { transaction });
  },

  // --------------------------------------------------------------- sections

  /** Active sections of Active classes of the school; one class when `classId` is given. */
  listActiveSections(schoolId: number, classId?: number): Promise<MstSchlClassSection[]> {
    return MstSchlClassSection.findAll({
      where: { status: 'Active', ...(classId ? { class_id: classId } : {}) },
      include: [
        {
          model: MstSchlClass,
          as: 'class',
          attributes: ['class_id', 'class_name'],
          where: { school_id: schoolId, status: 'Active' },
          required: true,
        },
      ],
      order: [
        ['class_id', 'ASC'],
        ['section_id', 'ASC'],
      ],
    });
  },

  /** An Active section whose class is an Active class of this school. Locks the section row in a transaction. */
  findActiveSection(
    sectionId: number,
    schoolId: number,
    transaction?: Transaction,
  ): Promise<MstSchlClassSection | null> {
    return MstSchlClassSection.findOne({
      where: { section_id: sectionId, status: 'Active' },
      include: [
        {
          model: MstSchlClass,
          as: 'class',
          attributes: ['class_id', 'class_name', 'school_id'],
          where: { school_id: schoolId, status: 'Active' },
          required: true,
        },
      ],
      transaction,
      lock: transaction ? { level: transaction.LOCK.UPDATE, of: MstSchlClassSection } : undefined,
    });
  },

  findActiveSectionsNamed(
    classId: number,
    names: string[],
    transaction?: Transaction,
    exceptSectionId?: number,
  ): Promise<MstSchlClassSection[]> {
    return MstSchlClassSection.findAll({
      where: {
        class_id: classId,
        status: 'Active',
        section_name: namesIn(names),
        ...(exceptSectionId ? { section_id: { [Op.ne]: exceptSectionId } } : {}),
      },
      attributes: ['section_id', 'section_name'],
      transaction,
    });
  },

  createSections(
    rows: MstSchlClassSectionCreationAttributes[],
    transaction: Transaction,
  ): Promise<MstSchlClassSection[]> {
    return MstSchlClassSection.bulkCreate(rows, { transaction });
  },

  /** Active sections of a class, A-Z by creation. */
  listSectionsOfClass(classId: number, transaction?: Transaction): Promise<MstSchlClassSection[]> {
    return MstSchlClassSection.findAll({
      where: { class_id: classId, status: 'Active' },
      order: [['section_id', 'ASC']],
      transaction,
    });
  },

  /** Sets every Active section of a class to InActive (used when the class itself is deleted). */
  async deactivateSectionsOfClass(classId: number, actorId: number, transaction: Transaction): Promise<number> {
    const [count] = await MstSchlClassSection.update(
      { status: 'InActive', modified_at: actorId },
      { where: { class_id: classId, status: 'Active' }, transaction },
    );
    return count;
  },
};
