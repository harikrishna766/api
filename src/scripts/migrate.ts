/**
 * Safe, idempotent migration:
 *  - creates the database if missing
 *  - creates tables for registered models if missing (sequelize.sync() with no force/alter)
 *  - seeds the default roles, the first super admin and India's states / districts / cities if missing
 *  - never drops or alters existing tables, so existing records are preserved; the one exception is
 *    mst_student's old father / mother / address / email columns, which are moved into mst_parent
 *    (see migrateStudentParents)
 */
import { readFileSync } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { Op, QueryTypes } from 'sequelize';
import type { ModelStatic, Model } from 'sequelize';
import { dbSslOptions } from '../config/database';
import { config } from '../config/environment';
import {
  sequelize,
  MstRole,
  MstSchool,
  MstUser,
  MstRevokedToken,
  MstState,
  MstDistrict,
  MstCity,
  MstParent,
  MstStudent,
  MstSchlClass,
  MstSchlClassSection,
  MstDepartment,
  MstTeacherRole,
  MstSchoolSubject,
  MstAcademicYear,
  TrnStudentClass,
  TrnStudentSectionChange,
  MstClassSubject,
  TrnExam,
  TrnExamClass,
  TrnExamSchedule,
  TrnExamScheduleChange,
  MstResultSettings,
  MstGradeScale,
  TrnMarksSheet,
  TrnStudentMark,
  TrnExamRemark,
  TrnExamResult,
  TrnMarksChange,
  MstFeeHead,
  MstFeeInstallment,
  TrnFeeStructure,
  TrnFeeStructureItem,
  TrnStudentFeeDue,
  TrnFeeConcession,
  TrnFeeReceipt,
  TrnFeeReceiptItem,
  MstStaff,
  MstStaffSubjectMapping,
  MstBellSchedule,
  MstBellSlot,
  MstSchoolDay,
  MstClassDaySchedule,
  TrnTimetable,
  TrnTimetableEntry,
  TrnTimetableChange,
  TrnChatUnanswered,
  TrnClassTeacher,
  TrnClassTeacherChange,
  DEFAULT_ROLES,
  ROLE_NAMES,
} from '../models';
import type { MstStateType } from '../models';
import { roleRepository } from '../repositories/role.repository';
import { studentClassRepository } from '../repositories/student-class.repository';
import { defaultAcademicYear } from '../services/academic-year.service';
import { PASSWORD_SALT_ROUNDS } from '../services/auth.service';
import { logger } from '../utils';

const ensureDatabase = async (): Promise<void> => {
  const connection = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    ssl: dbSslOptions(),
  });
  try {
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?',
      [config.db.name],
    );
    if (rows.length > 0) {
      logger.info(`Database "${config.db.name}" already exists`);
      return;
    }
    await connection.query(
      `CREATE DATABASE IF NOT EXISTS \`${config.db.name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    logger.info(`Database "${config.db.name}" created`);
  } finally {
    await connection.end();
  }
};

/** Father / mother columns that mst_student had before mst_parent existed. */
const LEGACY_PARENT_COLUMNS = [
  'father_name',
  'mother_name',
  'father_phone_no',
  'mother_phone_no',
  'father_addhar_no',
  'mother_addhar_no',
] as const;

/** mst_student columns that moved to mst_parent later (mst_student.email_id -> mst_parent.emailid). */
const MOVED_CONTACT_COLUMNS = ['address', 'email_id'] as const;

interface LegacyStudentRow {
  id: number;
  school_id: number;
  st_registration_no: string;
  father_name: string;
  mother_name: string;
  father_phone_no: string;
  mother_phone_no: string;
  father_addhar_no: string;
  mother_addhar_no: string;
  address: string;
  email_id: string;
}

/**
 * Converts an mst_student table from an older layout. Safe to re-run; does nothing on an up-to-date table.
 *  1. Before mst_parent existed (father / mother columns on mst_student): adds parent_id and creates one mst_parent
 *     row per family (school + father's Aadhaar). Each family keeps the login of its first student (user_id = that
 *     registration number), so existing credentials still work. Logins of later siblings are no longer linked to
 *     any parent and are logged.
 *  2. address / email_id still on mst_student: copied to mst_parent.address / emailid from each family's first
 *     student.
 * Then the old columns are dropped from mst_student.
 */
const migrateStudentParents = async (): Promise<void> => {
  const queryInterface = sequelize.getQueryInterface();
  const studentColumns = await queryInterface.describeTable('mst_student');
  const legacyParent = LEGACY_PARENT_COLUMNS.filter((c) => c in studentColumns);
  const legacyContact = MOVED_CONTACT_COLUMNS.filter((c) => c in studentColumns);
  if (legacyParent.length === 0 && legacyContact.length === 0) return;
  logger.info(`mst_student has old columns (${[...legacyParent, ...legacyContact].join(', ')}): moving them into mst_parent`);

  // Nullable while existing rows are filled in; made NOT NULL below.
  const parentColumns = await queryInterface.describeTable('mst_parent');
  if (!('address' in parentColumns)) {
    await sequelize.query('ALTER TABLE mst_parent ADD COLUMN address VARCHAR(500) NULL AFTER mother_aadhar_no');
  }
  if (!('emailid' in parentColumns)) {
    await sequelize.query('ALTER TABLE mst_parent ADD COLUMN emailid VARCHAR(255) NULL AFTER address');
  }

  if (legacyParent.length > 0) {
    if (!('parent_id' in studentColumns)) {
      await sequelize.query('ALTER TABLE mst_student ADD COLUMN parent_id INT NULL AFTER blood_group');
    }

    const rows = await sequelize.query<LegacyStudentRow>(
      `SELECT id, school_id, st_registration_no, ${[...LEGACY_PARENT_COLUMNS, ...legacyContact].join(', ')}
         FROM mst_student WHERE parent_id IS NULL ORDER BY id`,
      { type: QueryTypes.SELECT },
    );
    const unlinkedLogins: string[] = [];
    for (const row of rows) {
      await sequelize.transaction(async (transaction) => {
        let parent = await MstParent.findOne({
          where: { school_id: row.school_id, father_aadhar_no: row.father_addhar_no },
          transaction,
        });
        if (parent) {
          unlinkedLogins.push(row.st_registration_no);
        } else {
          const login = await MstUser.findOne({ where: { user_id: row.st_registration_no }, transaction });
          if (!login) {
            throw new Error(`Student ${row.id}: no parent login with user_id "${row.st_registration_no}" to link`);
          }
          parent = await MstParent.create(
            {
              school_id: row.school_id,
              user_id: login.id,
              father_name: row.father_name,
              mother_name: row.mother_name,
              father_ph_no: row.father_phone_no,
              mother_ph_no: row.mother_phone_no,
              father_aadhar_no: row.father_addhar_no,
              mother_aadhar_no: row.mother_addhar_no,
              address: row.address,
              emailid: row.email_id ?? login.emailid,
            },
            { transaction },
          );
        }
        await sequelize.query('UPDATE mst_student SET parent_id = :parentId WHERE id = :id', {
          replacements: { parentId: parent.parent_id, id: row.id },
          transaction,
        });
      });
    }
    if (rows.length > 0) logger.info(`Linked ${rows.length} student(s) to mst_parent`);
    if (unlinkedLogins.length > 0) {
      logger.warn(`Sibling logins no longer linked to a parent (deactivate if unwanted): ${unlinkedLogins.join(', ')}`);
    }

    const [fk] = await sequelize.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mst_student' AND COLUMN_NAME = 'parent_id'
          AND REFERENCED_TABLE_NAME = 'mst_parent'`,
      { type: QueryTypes.SELECT },
    );
    await sequelize.query(
      `ALTER TABLE mst_student MODIFY parent_id INT NOT NULL${
        Number(fk?.n) > 0
          ? ''
          : ', ADD CONSTRAINT mst_student_parent_id_fk FOREIGN KEY (parent_id) REFERENCES mst_parent (parent_id) ON UPDATE CASCADE ON DELETE RESTRICT'
      }`,
    );
  }

  // Families still without address / email: take them from the family's first student.
  if (legacyContact.length === MOVED_CONTACT_COLUMNS.length) {
    await sequelize.query(
      `UPDATE mst_parent p
         JOIN (SELECT parent_id, MIN(id) AS first_id FROM mst_student GROUP BY parent_id) f ON f.parent_id = p.parent_id
         JOIN mst_student s ON s.id = f.first_id
          SET p.address = COALESCE(p.address, s.address), p.emailid = COALESCE(p.emailid, s.email_id)
        WHERE p.address IS NULL OR p.emailid IS NULL`,
    );
  }
  const [missing] = await sequelize.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM mst_parent WHERE address IS NULL OR emailid IS NULL',
    { type: QueryTypes.SELECT },
  );
  if (Number(missing?.n) > 0) {
    throw new Error(`${missing.n} mst_parent row(s) have no address / emailid to copy; fill them in and re-run`);
  }
  await sequelize.query(
    'ALTER TABLE mst_parent MODIFY address VARCHAR(500) NOT NULL, MODIFY emailid VARCHAR(255) NOT NULL',
  );

  const drop = [...legacyParent, ...legacyContact];
  await sequelize.query(`ALTER TABLE mst_student ${drop.map((c) => `DROP COLUMN ${c}`).join(', ')}`);
  logger.info(`mst_student: dropped ${drop.join(', ')}; these details now live in mst_parent`);
};

/** st_addhar_path / st_photo_path became optional: documents are uploaded after registration by the parent / student. */
const makeStudentDocumentsOptional = async (): Promise<void> => {
  const columns = await sequelize.getQueryInterface().describeTable('mst_student');
  const required = (['st_addhar_path', 'st_photo_path'] as const).filter((c) => columns[c] && !columns[c].allowNull);
  if (required.length === 0) return;
  await sequelize.query(
    `ALTER TABLE mst_student ${required.map((c) => `MODIFY ${c} VARCHAR(500) NULL DEFAULT NULL`).join(', ')}`,
  );
  logger.info(`mst_student: ${required.join(', ')} now optional (uploaded later by the parent / student)`);
};

/** Unique indexes added to mst_parent after it was first created (sync() never adds indexes to existing tables). */
const ensureParentAadhaarIndexes = async (): Promise<void> => {
  const queryInterface = sequelize.getQueryInterface();
  const present = new Set(
    ((await queryInterface.showIndex('mst_parent')) as Array<{ name: string }>).map((index) => index.name),
  );
  for (const column of ['father_aadhar_no', 'mother_aadhar_no'] as const) {
    const name = `uq_mst_parent_school_${column.replace('_no', '')}`;
    if (present.has(name)) continue;
    await queryInterface.addIndex('mst_parent', ['school_id', column], { name, unique: true });
    logger.info(`mst_parent: unique index ${name} added`);
  }
};

const columnsOf = async (table: string) => sequelize.getQueryInterface().describeTable(table);
const indexNames = async (table: string) =>
  new Set(((await sequelize.getQueryInterface().showIndex(table)) as Array<{ name: string }>).map((i) => i.name));

/** mst_schl_classes.class_order (filled in creation order per school) and mst_schl_class_sections.max_strength. */
const addClassOrderAndStrength = async (): Promise<void> => {
  if (!('class_order' in (await columnsOf('mst_schl_classes')))) {
    await sequelize.query('ALTER TABLE mst_schl_classes ADD COLUMN class_order INT NULL DEFAULT NULL AFTER class_name');
    logger.info('mst_schl_classes: class_order added');
  }
  // Classes without an order go after the ordered ones of their school, in creation order.
  const [, filled] = await sequelize.query(
    `UPDATE mst_schl_classes c
       JOIN (SELECT class_id,
                    (SELECT COALESCE(MAX(o.class_order), 0) FROM mst_schl_classes o WHERE o.school_id = x.school_id)
                      + ROW_NUMBER() OVER (PARTITION BY school_id ORDER BY class_id) AS n
               FROM mst_schl_classes x WHERE x.class_order IS NULL) r ON r.class_id = c.class_id
        SET c.class_order = r.n`,
  );
  const changed = Number((filled as { affectedRows?: number })?.affectedRows ?? 0);
  if (changed > 0) logger.info(`mst_schl_classes: class_order set for ${changed} class(es) (creation order)`);

  if (!('max_strength' in (await columnsOf('mst_schl_class_sections')))) {
    await sequelize.query(
      'ALTER TABLE mst_schl_class_sections ADD COLUMN max_strength SMALLINT UNSIGNED NULL DEFAULT NULL AFTER section_name',
    );
    logger.info('mst_schl_class_sections: max_strength added');
  }
};

/** trn_exams.results_status and when / by whom results were locked and published (marks module). */
const addExamResultColumns = async (): Promise<void> => {
  const columns = await columnsOf('trn_exams');
  const add = [
    ["results_status", "ENUM('Pending','Locked','Published') NOT NULL DEFAULT 'Pending'"],
    ['results_locked_on', 'DATETIME NULL DEFAULT NULL'],
    ['results_locked_by', 'INT NULL DEFAULT NULL'],
    ['results_published_on', 'DATETIME NULL DEFAULT NULL'],
    ['results_published_by', 'INT NULL DEFAULT NULL'],
  ].filter(([column]) => !(column in columns));
  if (add.length === 0) return;
  await sequelize.query(`ALTER TABLE trn_exams ${add.map(([c, type]) => `ADD COLUMN ${c} ${type} AFTER cancelled_on`).join(', ')}`);
  logger.info(`trn_exams: ${add.map(([c]) => c).join(', ')} added`);
};

/** mst_class_subjects.periods_per_week (timetable module). */
const addPeriodsPerWeek = async (): Promise<void> => {
  if ('periods_per_week' in (await columnsOf('mst_class_subjects'))) return;
  await sequelize.query('ALTER TABLE mst_class_subjects ADD COLUMN periods_per_week TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER display_order');
  logger.info('mst_class_subjects: periods_per_week added');
};

/** mst_student.join_class_id / current_class_id / current_section_id with their foreign keys and index. */
const addStudentClassColumns = async (): Promise<void> => {
  const columns = await columnsOf('mst_student');
  const add = [
    ['join_class_id', 'mst_schl_classes', 'class_id'],
    ['current_class_id', 'mst_schl_classes', 'class_id'],
    ['current_section_id', 'mst_schl_class_sections', 'section_id'],
  ].filter(([column]) => !(column in columns));
  if (add.length > 0) {
    await sequelize.query(
      `ALTER TABLE mst_student ${add
        .map(
          ([column, table, key]) =>
            `ADD COLUMN ${column} INT NULL DEFAULT NULL AFTER admission_date, ` +
            `ADD CONSTRAINT mst_student_${column}_fk FOREIGN KEY (${column}) REFERENCES ${table} (${key}) ON UPDATE CASCADE ON DELETE RESTRICT`,
        )
        .join(', ')}`,
    );
    logger.info(`mst_student: ${add.map(([c]) => c).join(', ')} added`);
  }
  if (!(await indexNames('mst_student')).has('idx_mst_student_current_class')) {
    await sequelize.query(
      'CREATE INDEX idx_mst_student_current_class ON mst_student (school_id, current_class_id, current_section_id)',
    );
    logger.info('mst_student: index idx_mst_student_current_class added');
  }
};

/**
 * Database-level rules sync() can't create (generated columns):
 *  - trn_student_class: no repeated roll number within a section, or within a class without sections
 *  - mst_academic_years: at most one current year per school
 *  - trn_timetables: one timetable per section, or per class without sections
 */
const addGeneratedUniqueKeys = async (): Promise<void> => {
  const steps = [
    {
      table: 'trn_student_class',
      column: 'section_key',
      expression: 'IFNULL(section_id, 0)',
      index: 'uq_trn_student_class_roll',
      fields: 'school_id, academic_year_id, class_id, section_key, roll_no',
    },
    {
      table: 'mst_academic_years',
      column: 'current_school_key',
      expression: 'IF(is_current, school_id, NULL)',
      index: 'uq_mst_academic_years_one_current',
      fields: 'current_school_key',
    },
    {
      table: 'trn_timetables',
      column: 'section_key',
      expression: 'IFNULL(section_id, 0)',
      index: 'uq_trn_timetables_section',
      fields: 'academic_year_id, class_id, section_key',
    },
    {
      table: 'trn_class_teachers',
      column: 'section_key',
      expression: 'IFNULL(section_id, 0)',
      index: 'uq_trn_class_teachers_section',
      fields: 'academic_year_id, class_id, section_key',
    },
  ];
  for (const step of steps) {
    if (!(step.column in (await columnsOf(step.table)))) {
      await sequelize.query(`ALTER TABLE ${step.table} ADD COLUMN ${step.column} INT AS (${step.expression}) STORED`);
      logger.info(`${step.table}: generated column ${step.column} added`);
    }
    if (!(await indexNames(step.table)).has(step.index)) {
      await sequelize.query(`CREATE UNIQUE INDEX ${step.index} ON ${step.table} (${step.fields})`);
      logger.info(`${step.table}: unique index ${step.index} added`);
    }
  }
};

/** Schools without any academic year get the default current one (April-March containing today). */
const seedAcademicYears = async (): Promise<void> => {
  const schools = await sequelize.query<{ school_id: number; school_code: string }>(
    `SELECT s.school_id, s.school_code FROM mst_schools s
      WHERE NOT EXISTS (SELECT 1 FROM mst_academic_years y WHERE y.school_id = s.school_id)`,
    { type: QueryTypes.SELECT },
  );
  const year = defaultAcademicYear();
  for (const school of schools) {
    await MstAcademicYear.create({ school_id: school.school_id, ...year, is_current: true, created_at: 0 });
    logger.info(`Academic year ${year.year_name} created as current for ${school.school_code}`);
  }
};

/**
 * Students saved when the class was free text (mst_student.join_class): the text is matched to the school's Active
 * class of that name, which becomes join_class_id and the student's class in the current year (no section, no roll
 * number). Unmatched students are listed; the column is dropped once every student is matched (re-run after
 * creating the missing classes, or place them with POST /assignStudentsClass).
 */
const migrateJoinClass = async (): Promise<void> => {
  if (!('join_class' in (await columnsOf('mst_student')))) return;
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `UPDATE mst_student s
         JOIN mst_schl_classes c ON c.school_id = s.school_id AND c.status = 'Active' AND c.class_name = TRIM(s.join_class)
          SET s.join_class_id = c.class_id
        WHERE s.join_class_id IS NULL`,
      { transaction },
    );
    const [, inserted] = await sequelize.query(
      `INSERT INTO trn_student_class
              (school_id, student_id, academic_year_id, class_id, section_id, roll_no, status, created_by, created_on, updated_by, updated_on)
       SELECT s.school_id, s.id, y.academic_year_id, s.join_class_id, NULL, NULL,
              IF(s.status = 'Active', 'Studying', 'Left'), s.created_by, NOW(), s.created_by, NOW()
         FROM mst_student s
         JOIN mst_academic_years y ON y.school_id = s.school_id AND y.is_current = 1
        WHERE s.join_class_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM trn_student_class t WHERE t.student_id = s.id)`,
      { transaction },
    );
    const placed = Number((inserted as { affectedRows?: number })?.affectedRows ?? inserted ?? 0);
    if (placed > 0) {
      logger.info(`Placed ${placed} existing student(s) in their joining class for the current year (no section / roll number yet)`);
    }
  });

  const unmatched = await sequelize.query<{ st_registration_no: string; join_class: string; school_code: string }>(
    'SELECT st_registration_no, join_class, school_code FROM mst_student WHERE join_class_id IS NULL ORDER BY id',
    { type: QueryTypes.SELECT },
  );
  if (unmatched.length === 0) {
    await sequelize.query('ALTER TABLE mst_student DROP COLUMN join_class');
    logger.info('mst_student: join_class (text) dropped; every student has join_class_id');
    return;
  }
  // Kept (nullable) until every student is matched; new students no longer fill it.
  await sequelize.query('ALTER TABLE mst_student MODIFY join_class VARCHAR(20) NULL DEFAULT NULL');
  logger.warn(
    `${unmatched.length} student(s) have a join_class that matches no active class of their school, so they have no class yet: ` +
      unmatched.map((u) => `${u.st_registration_no} ("${u.join_class}")`).join(', ') +
      '. Create the class and re-run npm run migrate, or place them with POST /assignStudentsClass',
  );
};

/** mst_student.current_class_id / current_section_id from each school's current year. */
const syncCurrentClasses = async (): Promise<void> => {
  const schools = await MstSchool.findAll({ attributes: ['school_id'] });
  for (const school of schools) await studentClassRepository.syncCurrent(school.school_id, null);
};

/**
 * Class teachers moved from mst_staff (one class each) to trn_class_teachers (per year, any number per teacher).
 * Once: each Active staff member's class becomes a row of the school's current year, unless that year already has
 * rows. Logged as "Copied". The old columns stay, kept in step by the app, for one release.
 */
const copyLegacyClassTeachers = async (): Promise<void> => {
  const schools = await MstSchool.findAll({ attributes: ['school_id'] });
  for (const { school_id: schoolId } of schools) {
    const year = await MstAcademicYear.findOne({ where: { school_id: schoolId, is_current: true } });
    if (!year) continue;
    if (await TrnClassTeacher.count({ where: { school_id: schoolId } })) continue;
    const staff = await MstStaff.findAll({
      where: { school_id: schoolId, status: 'Active', class_teacher_class_id: { [Op.ne]: null } },
      order: [['staff_id', 'ASC']],
    });
    const taken = new Set<string>();
    let copied = 0;
    for (const s of staff) {
      const key = `${s.class_teacher_class_id}:${s.class_teacher_section_id ?? 0}`;
      if (taken.has(key)) continue;
      taken.add(key);
      const row = { school_id: schoolId, academic_year_id: year.academic_year_id, class_id: s.class_teacher_class_id as number, section_id: s.class_teacher_section_id };
      await TrnClassTeacher.create({ ...row, staff_id: s.staff_id, assigned_by: s.updated_by ?? s.created_by });
      await TrnClassTeacherChange.create({ ...row, action: 'Copied', new_staff_id: s.staff_id, reason: 'Moved from the staff record', changed_by: s.updated_by ?? s.created_by });
      copied += 1;
    }
    if (copied) logger.info(`School ${schoolId}: ${copied} class teacher(s) copied to trn_class_teachers (${year.year_name})`);
  }
};

const ensureTables = async (): Promise<void> => {
  await sequelize.authenticate();
  const queryInterface = sequelize.getQueryInterface();
  const existing = new Set(
    (await queryInterface.showAllTables()).map((t) =>
      typeof t === 'string' ? t : (t as { tableName: string }).tableName,
    ),
  );

  // Columns added to existing tables first: sync() adds a model's missing indexes to existing tables, and those
  // indexes need the columns.
  if (existing.has('mst_schl_classes')) await addClassOrderAndStrength();
  if (existing.has('mst_student')) await addStudentClassColumns();
  if (existing.has('trn_exams')) await addExamResultColumns();
  if (existing.has('mst_class_subjects')) await addPeriodsPerWeek();

  // Plain sync(): CREATE TABLE IF NOT EXISTS (plus missing indexes), in foreign-key order. No force, no alter.
  await sequelize.sync();
  if (existing.has('mst_student')) await migrateStudentParents();
  if (existing.has('mst_student')) await makeStudentDocumentsOptional();
  if (existing.has('mst_parent')) await ensureParentAadhaarIndexes();
  await addGeneratedUniqueKeys();
  await seedAcademicYears();
  await migrateJoinClass();
  await syncCurrentClasses();
  await copyLegacyClassTeachers();

  const models: ModelStatic<Model>[] = [
    MstRole,
    MstSchool,
    MstUser,
    MstRevokedToken,
    MstState,
    MstDistrict,
    MstCity,
    MstParent,
    MstStudent,
    MstSchlClass,
    MstSchlClassSection,
    MstDepartment,
    MstTeacherRole,
    MstSchoolSubject,
    MstAcademicYear,
    TrnStudentClass,
    TrnStudentSectionChange,
    MstClassSubject,
    TrnExam,
    TrnExamClass,
    TrnExamSchedule,
    TrnExamScheduleChange,
    MstResultSettings,
    MstGradeScale,
    TrnMarksSheet,
    TrnStudentMark,
    TrnExamRemark,
    TrnExamResult,
    TrnMarksChange,
    MstFeeHead,
    MstFeeInstallment,
    TrnFeeStructure,
    TrnFeeStructureItem,
    TrnStudentFeeDue,
    TrnFeeConcession,
    TrnFeeReceipt,
    TrnFeeReceiptItem,
    MstStaff,
    MstStaffSubjectMapping,
    MstBellSchedule,
    MstBellSlot,
    MstSchoolDay,
    MstClassDaySchedule,
    TrnTimetable,
    TrnTimetableEntry,
    TrnTimetableChange,
    TrnChatUnanswered,
    TrnClassTeacher,
    TrnClassTeacherChange,
  ];
  for (const model of models) {
    const table = model.getTableName() as string;
    if (!existing.has(table)) {
      logger.info(`Table "${table}" created`);
      continue;
    }
    logger.info(`Table "${table}" already exists (left unchanged)`);
    // sync() never adds columns to an existing table; warn when the model has columns the table lacks.
    const columns = Object.keys(await queryInterface.describeTable(table));
    const missing = Object.values(model.getAttributes())
      .map((a) => a.field as string)
      .filter((field) => !columns.includes(field));
    if (missing.length > 0) {
      logger.warn(`Table "${table}" is missing columns: ${missing.join(', ')}. Add them with a manual migration.`);
    }
  }
};

const seedRoles = async (): Promise<void> => {
  for (const roleName of DEFAULT_ROLES) {
    const { created } = await roleRepository.ensureExists(roleName);
    if (created) logger.info(`Role "${roleName}" inserted`);
  }
  logger.info(`Roles present: ${DEFAULT_ROLES.join(', ')}`);
};

const seedSuperAdmin = async (): Promise<void> => {
  const { userId, password, name, email } = config.superAdmin;
  if (!userId || !password) {
    logger.warn('SUPER_ADMIN_USER_ID / SUPER_ADMIN_PASSWORD not set: skipping super admin creation');
    return;
  }
  if (await MstUser.count({ where: { user_id: userId } })) {
    logger.info(`Super admin "${userId}" already exists (left unchanged)`);
    return;
  }
  const role = await MstRole.findOne({ where: { role_name: ROLE_NAMES.SUPER_ADMIN } });
  if (!role) throw new Error('superAdmin role missing after seeding');

  await MstUser.create({
    user_id: userId,
    password: await bcrypt.hash(password, PASSWORD_SALT_ROUNDS),
    name,
    emailid: email ?? null,
    school_id: null,
    role_id: role.role_id,
    // Password was chosen by whoever set up .env, so treat it as already changed (no forced change).
    ischangepassword: true,
    status: 'Active',
  });
  logger.info(`Super admin "${userId}" created`);
};

interface LocationSeed {
  states: Array<{
    lgd_code: number;
    name: string;
    type: MstStateType;
    districts: Array<{ lgd_code: number; name: string; cities: string[] }>;
  }>;
}

// Same path from src/scripts (ts-node) and dist/scripts (compiled).
const LOCATIONS_FILE = path.resolve(__dirname, '../../data/india-locations.json');
const CHUNK = 1000;

/** Inserts missing states, districts and cities. Existing rows (matched by LGD code / name) are left as they are. */
const seedLocations = async (): Promise<void> => {
  const seed = JSON.parse(readFileSync(LOCATIONS_FILE, 'utf8')) as LocationSeed;
  const before = {
    states: await MstState.count(),
    districts: await MstDistrict.count(),
    cities: await MstCity.count(),
  };

  await sequelize.transaction(async (transaction) => {
    await MstState.bulkCreate(
      seed.states.map((s) => ({ lgd_code: s.lgd_code, state_name: s.name, state_type: s.type })),
      { ignoreDuplicates: true, transaction },
    );
    const stateIds = new Map(
      (await MstState.findAll({ attributes: ['state_id', 'lgd_code'], transaction })).map((s) => [s.lgd_code, s.state_id]),
    );

    const districtRows = seed.states.flatMap((s) =>
      s.districts.map((d) => ({ state_id: stateIds.get(s.lgd_code) as number, lgd_code: d.lgd_code, district_name: d.name })),
    );
    await MstDistrict.bulkCreate(districtRows, { ignoreDuplicates: true, transaction });
    const districtIds = new Map(
      (await MstDistrict.findAll({ attributes: ['district_id', 'lgd_code'], transaction })).map((d) => [
        d.lgd_code,
        d.district_id,
      ]),
    );

    const cityRows = seed.states.flatMap((s) =>
      s.districts.flatMap((d) =>
        d.cities.map((city) => ({
          state_id: stateIds.get(s.lgd_code) as number,
          district_id: districtIds.get(d.lgd_code) as number,
          city_name: city,
        })),
      ),
    );
    for (let i = 0; i < cityRows.length; i += CHUNK) {
      await MstCity.bulkCreate(cityRows.slice(i, i + CHUNK), { ignoreDuplicates: true, transaction });
    }
  });

  const added = {
    states: (await MstState.count()) - before.states,
    districts: (await MstDistrict.count()) - before.districts,
    cities: (await MstCity.count()) - before.cities,
  };
  logger.info(`Locations seeded: +${added.states} states, +${added.districts} districts, +${added.cities} cities`);
};

const migrate = async (): Promise<void> => {
  let exitCode = 0;
  try {
    logger.info('Starting migration...');
    await ensureDatabase();
    await ensureTables();
    await seedRoles();
    await seedSuperAdmin();
    await seedLocations();
    logger.info('Migration completed successfully');
  } catch (error) {
    logger.error('Migration failed', error);
    exitCode = 1;
  } finally {
    await sequelize.close().catch(() => undefined);
  }
  process.exit(exitCode);
};

void migrate();
