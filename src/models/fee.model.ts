/**
 * Student fees:
 *  - mst_fee_heads: kinds of fee (Tuition, Admission, Books, Transport ...)
 *  - mst_fee_installments: when money is due in a school year (Term 1 due 10 Jun ...), with the late-fee rule
 *  - trn_fee_structures + trn_fee_structure_items: what a class pays in a year (head x installment = amount)
 *  - trn_student_fee_dues: each student's dues, created from the class's structure when the student is placed
 *  - trn_fee_concessions: discounts (% or amount, one head or all)
 *  - trn_fee_receipts + trn_fee_receipt_items: payments; never edited, only cancelled with a reason
 * Money columns are DECIMAL(10,2): exact rupees and paise.
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstStudent } from './mst-student.model';

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  references: { model, key },
  onUpdate: 'CASCADE',
  onDelete: 'RESTRICT',
});
const money = (allowNull = false) => ({ type: DataTypes.DECIMAL(10, 2), allowNull, defaultValue: allowNull ? null : 0 });
const auditColumns = () => ({
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
});
const auditOptions = { freezeTableName: true, timestamps: true, createdAt: 'created_on', updatedAt: 'updated_on' } as const;
type AuditOptional = 'created_on' | 'updated_by' | 'updated_on';
interface Audit {
  created_by: number;
  created_on: Date;
  updated_by: number | null;
  updated_on: Date;
}

// ----------------------------------------------------------- mst_fee_heads

/** Recurring: every student of the class. One-time: new admissions only. Optional: only students it's assigned to. */
export const FEE_HEAD_TYPES = ['Recurring', 'One-time', 'Optional'] as const;
export type FeeHeadType = (typeof FEE_HEAD_TYPES)[number];
export const FEE_STATUSES = ['Active', 'InActive'] as const;
export type FeeStatus = (typeof FEE_STATUSES)[number];

export interface MstFeeHeadAttributes extends Audit {
  fee_head_id: number;
  school_id: number;
  head_name: string;
  head_type: FeeHeadType;
  status: FeeStatus;
}
export class MstFeeHead
  extends Model<MstFeeHeadAttributes, Optional<MstFeeHeadAttributes, 'fee_head_id' | 'status' | AuditOptional>>
  implements MstFeeHeadAttributes
{
  declare fee_head_id: number;
  declare school_id: number;
  declare head_name: string;
  declare head_type: FeeHeadType;
  declare status: FeeStatus;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstFeeHead {
    MstFeeHead.init(
      {
        fee_head_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        head_name: { type: DataTypes.STRING(100), allowNull: false },
        head_type: { type: DataTypes.ENUM(...FEE_HEAD_TYPES), allowNull: false },
        status: { type: DataTypes.ENUM(...FEE_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'MstFeeHead',
        tableName: 'mst_fee_heads',
        ...auditOptions,
        indexes: [{ name: 'uq_mst_fee_heads_name', unique: true, fields: ['school_id', 'head_name'] }],
      },
    );
    return MstFeeHead;
  }
}

// --------------------------------------------------- mst_fee_installments

/** None: no late fee. Flat: a fixed amount once overdue. PerDay: amount x days overdue, up to the cap. */
export const LATE_FEE_TYPES = ['None', 'Flat', 'PerDay'] as const;
export type LateFeeType = (typeof LATE_FEE_TYPES)[number];

export interface MstFeeInstallmentAttributes extends Audit {
  installment_id: number;
  school_id: number;
  academic_year_id: number;
  installment_name: string;
  /** YYYY-MM-DD */
  due_date: string;
  display_order: number;
  late_fee_type: LateFeeType;
  late_fee_amount: number;
  late_fee_cap: number | null;
  grace_days: number;
}
export class MstFeeInstallment
  extends Model<
    MstFeeInstallmentAttributes,
    Optional<MstFeeInstallmentAttributes, 'installment_id' | 'late_fee_type' | 'late_fee_amount' | 'late_fee_cap' | 'grace_days' | AuditOptional>
  >
  implements MstFeeInstallmentAttributes
{
  declare installment_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare installment_name: string;
  declare due_date: string;
  declare display_order: number;
  declare late_fee_type: LateFeeType;
  declare late_fee_amount: number;
  declare late_fee_cap: number | null;
  declare grace_days: number;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstFeeInstallment {
    MstFeeInstallment.init(
      {
        installment_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        installment_name: { type: DataTypes.STRING(50), allowNull: false },
        due_date: { type: DataTypes.DATEONLY, allowNull: false },
        display_order: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
        late_fee_type: { type: DataTypes.ENUM(...LATE_FEE_TYPES), allowNull: false, defaultValue: 'None' },
        late_fee_amount: money(),
        late_fee_cap: money(true),
        grace_days: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'MstFeeInstallment',
        tableName: 'mst_fee_installments',
        ...auditOptions,
        indexes: [{ name: 'uq_mst_fee_installments_name', unique: true, fields: ['academic_year_id', 'installment_name'] }],
      },
    );
    return MstFeeInstallment;
  }
}

// ------------------------------------------------------- trn_fee_structures

export interface TrnFeeStructureAttributes extends Audit {
  structure_id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
}
export class TrnFeeStructure
  extends Model<TrnFeeStructureAttributes, Optional<TrnFeeStructureAttributes, 'structure_id' | AuditOptional>>
  implements TrnFeeStructureAttributes
{
  declare structure_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare items?: TrnFeeStructureItem[];

  static initModel(sequelize: Sequelize): typeof TrnFeeStructure {
    TrnFeeStructure.init(
      {
        structure_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnFeeStructure',
        tableName: 'trn_fee_structures',
        ...auditOptions,
        indexes: [{ name: 'uq_trn_fee_structures_class', unique: true, fields: ['academic_year_id', 'class_id'] }],
      },
    );
    return TrnFeeStructure;
  }
}

export interface TrnFeeStructureItemAttributes {
  item_id: number;
  structure_id: number;
  fee_head_id: number;
  installment_id: number;
  amount: number;
}
export class TrnFeeStructureItem
  extends Model<TrnFeeStructureItemAttributes, Optional<TrnFeeStructureItemAttributes, 'item_id'>>
  implements TrnFeeStructureItemAttributes
{
  declare item_id: number;
  declare structure_id: number;
  declare fee_head_id: number;
  declare installment_id: number;
  declare amount: number;

  declare head?: MstFeeHead;
  declare installment?: MstFeeInstallment;

  static initModel(sequelize: Sequelize): typeof TrnFeeStructureItem {
    TrnFeeStructureItem.init(
      {
        item_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        structure_id: fk('trn_fee_structures', 'structure_id'),
        fee_head_id: fk('mst_fee_heads', 'fee_head_id'),
        installment_id: fk('mst_fee_installments', 'installment_id'),
        amount: money(),
      },
      {
        sequelize,
        modelName: 'TrnFeeStructureItem',
        tableName: 'trn_fee_structure_items',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'uq_trn_fee_structure_items', unique: true, fields: ['structure_id', 'fee_head_id', 'installment_id'] }],
      },
    );
    return TrnFeeStructureItem;
  }
}

// ---------------------------------------------------- trn_student_fee_dues

export const DUE_STATUSES = ['Due', 'Partly paid', 'Paid', 'Waived', 'Cancelled'] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
/** Structure: from the class's structure. Optional: an optional head assigned to the student. */
export const DUE_SOURCES = ['Structure', 'Optional'] as const;
export type DueSource = (typeof DUE_SOURCES)[number];

export interface TrnStudentFeeDueAttributes extends Audit {
  due_id: number;
  school_id: number;
  academic_year_id: number;
  student_id: number;
  class_id: number;
  fee_head_id: number;
  installment_id: number;
  /** YYYY-MM-DD (copied from the installment). */
  due_date: string;
  amount: number;
  concession_amount: number;
  /** amount - concession_amount */
  net_amount: number;
  paid_amount: number;
  late_fee_paid: number;
  status: DueStatus;
  source: DueSource;
}
export class TrnStudentFeeDue
  extends Model<
    TrnStudentFeeDueAttributes,
    Optional<TrnStudentFeeDueAttributes, 'due_id' | 'concession_amount' | 'paid_amount' | 'late_fee_paid' | 'status' | 'source' | AuditOptional>
  >
  implements TrnStudentFeeDueAttributes
{
  declare due_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare student_id: number;
  declare class_id: number;
  declare fee_head_id: number;
  declare installment_id: number;
  declare due_date: string;
  declare amount: number;
  declare concession_amount: number;
  declare net_amount: number;
  declare paid_amount: number;
  declare late_fee_paid: number;
  declare status: DueStatus;
  declare source: DueSource;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare head?: MstFeeHead;
  declare installment?: MstFeeInstallment;
  declare student?: MstStudent;

  static initModel(sequelize: Sequelize): typeof TrnStudentFeeDue {
    TrnStudentFeeDue.init(
      {
        due_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        student_id: fk('mst_student', 'id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        fee_head_id: fk('mst_fee_heads', 'fee_head_id'),
        installment_id: fk('mst_fee_installments', 'installment_id'),
        due_date: { type: DataTypes.DATEONLY, allowNull: false },
        amount: money(),
        concession_amount: money(),
        net_amount: money(),
        paid_amount: money(),
        late_fee_paid: money(),
        status: { type: DataTypes.ENUM(...DUE_STATUSES), allowNull: false, defaultValue: 'Due' },
        source: { type: DataTypes.ENUM(...DUE_SOURCES), allowNull: false, defaultValue: 'Structure' },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnStudentFeeDue',
        tableName: 'trn_student_fee_dues',
        ...auditOptions,
        indexes: [
          // One due per student, head and installment; a cancelled one is reused if it applies again.
          { name: 'uq_trn_student_fee_dues', unique: true, fields: ['student_id', 'academic_year_id', 'fee_head_id', 'installment_id'] },
          // Defaulters / dues reports.
          { name: 'idx_trn_student_fee_dues_school', fields: ['school_id', 'academic_year_id', 'status', 'due_date'] },
          { name: 'idx_trn_student_fee_dues_class', fields: ['school_id', 'academic_year_id', 'class_id'] },
        ],
      },
    );
    return TrnStudentFeeDue;
  }
}

// ------------------------------------------------------- trn_fee_concessions

export const CONCESSION_TYPES = ['Sibling', 'Staff child', 'Scholarship', 'RTE', 'Other'] as const;
export type ConcessionType = (typeof CONCESSION_TYPES)[number];
export const CONCESSION_MODES = ['Percent', 'Amount'] as const;
export type ConcessionMode = (typeof CONCESSION_MODES)[number];
export const CONCESSION_STATUSES = ['Active', 'Revoked'] as const;
export type ConcessionStatus = (typeof CONCESSION_STATUSES)[number];

export interface TrnFeeConcessionAttributes extends Audit {
  concession_id: number;
  school_id: number;
  academic_year_id: number;
  student_id: number;
  /** NULL = every head. */
  fee_head_id: number | null;
  concession_type: ConcessionType;
  mode: ConcessionMode;
  /** Percent: 0-100. Amount: rupees off each matching due. */
  value: number;
  reason: string;
  status: ConcessionStatus;
  revoke_reason: string | null;
}
export class TrnFeeConcession
  extends Model<TrnFeeConcessionAttributes, Optional<TrnFeeConcessionAttributes, 'concession_id' | 'fee_head_id' | 'status' | 'revoke_reason' | AuditOptional>>
  implements TrnFeeConcessionAttributes
{
  declare concession_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare student_id: number;
  declare fee_head_id: number | null;
  declare concession_type: ConcessionType;
  declare mode: ConcessionMode;
  declare value: number;
  declare reason: string;
  declare status: ConcessionStatus;
  declare revoke_reason: string | null;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare head?: MstFeeHead | null;

  static initModel(sequelize: Sequelize): typeof TrnFeeConcession {
    TrnFeeConcession.init(
      {
        concession_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        student_id: fk('mst_student', 'id'),
        fee_head_id: { ...fk('mst_fee_heads', 'fee_head_id', true), defaultValue: null },
        concession_type: { type: DataTypes.ENUM(...CONCESSION_TYPES), allowNull: false },
        mode: { type: DataTypes.ENUM(...CONCESSION_MODES), allowNull: false },
        value: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
        reason: { type: DataTypes.STRING(500), allowNull: false },
        status: { type: DataTypes.ENUM(...CONCESSION_STATUSES), allowNull: false, defaultValue: 'Active' },
        revoke_reason: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnFeeConcession',
        tableName: 'trn_fee_concessions',
        ...auditOptions,
        indexes: [{ name: 'idx_trn_fee_concessions_student', fields: ['student_id', 'academic_year_id', 'status'] }],
      },
    );
    return TrnFeeConcession;
  }
}

// ---------------------------------------------------------- trn_fee_receipts

export const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'Cheque', 'Bank transfer'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export const RECEIPT_STATUSES = ['Active', 'Cancelled'] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

export interface TrnFeeReceiptAttributes {
  receipt_id: number;
  school_id: number;
  /** The school year the receipt is numbered in. */
  academic_year_id: number;
  student_id: number;
  /** "NPS001/26-27/000123" */
  receipt_no: string;
  receipt_seq: number;
  /** YYYY-MM-DD */
  payment_date: string;
  payment_mode: PaymentMode;
  reference_no: string | null;
  /** Fee amount + late fee. */
  total_amount: number;
  late_fee_total: number;
  remarks: string | null;
  /** Client-sent key: the same payment submitted twice returns the first receipt. */
  idempotency_key: string | null;
  status: ReceiptStatus;
  cancel_reason: string | null;
  cancelled_by: number | null;
  cancelled_on: Date | null;
  collected_by: number;
  created_on: Date;
}
export class TrnFeeReceipt
  extends Model<
    TrnFeeReceiptAttributes,
    Optional<TrnFeeReceiptAttributes, 'receipt_id' | 'reference_no' | 'remarks' | 'idempotency_key' | 'status' | 'cancel_reason' | 'cancelled_by' | 'cancelled_on' | 'created_on'>
  >
  implements TrnFeeReceiptAttributes
{
  declare receipt_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare student_id: number;
  declare receipt_no: string;
  declare receipt_seq: number;
  declare payment_date: string;
  declare payment_mode: PaymentMode;
  declare reference_no: string | null;
  declare total_amount: number;
  declare late_fee_total: number;
  declare remarks: string | null;
  declare idempotency_key: string | null;
  declare status: ReceiptStatus;
  declare cancel_reason: string | null;
  declare cancelled_by: number | null;
  declare cancelled_on: Date | null;
  declare collected_by: number;
  declare created_on: Date;

  declare items?: TrnFeeReceiptItem[];
  declare student?: MstStudent;

  static initModel(sequelize: Sequelize): typeof TrnFeeReceipt {
    TrnFeeReceipt.init(
      {
        receipt_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        student_id: fk('mst_student', 'id'),
        receipt_no: { type: DataTypes.STRING(40), allowNull: false },
        receipt_seq: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
        payment_date: { type: DataTypes.DATEONLY, allowNull: false },
        payment_mode: { type: DataTypes.ENUM(...PAYMENT_MODES), allowNull: false },
        reference_no: { type: DataTypes.STRING(100), allowNull: true, defaultValue: null },
        total_amount: money(),
        late_fee_total: money(),
        remarks: { type: DataTypes.STRING(300), allowNull: true, defaultValue: null },
        idempotency_key: { type: DataTypes.STRING(64), allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...RECEIPT_STATUSES), allowNull: false, defaultValue: 'Active' },
        cancel_reason: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        cancelled_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        cancelled_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        collected_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnFeeReceipt',
        tableName: 'trn_fee_receipts',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: false,
        indexes: [
          { name: 'uq_trn_fee_receipts_no', unique: true, fields: ['school_id', 'receipt_no'] },
          { name: 'uq_trn_fee_receipts_idempotency', unique: true, fields: ['school_id', 'idempotency_key'] },
          { name: 'idx_trn_fee_receipts_student', fields: ['student_id', 'payment_date'] },
          // Collection reports.
          { name: 'idx_trn_fee_receipts_date', fields: ['school_id', 'payment_date', 'status'] },
        ],
      },
    );
    return TrnFeeReceipt;
  }
}

export interface TrnFeeReceiptItemAttributes {
  item_id: number;
  receipt_id: number;
  due_id: number;
  amount: number;
  late_fee: number;
}
export class TrnFeeReceiptItem
  extends Model<TrnFeeReceiptItemAttributes, Optional<TrnFeeReceiptItemAttributes, 'item_id' | 'late_fee'>>
  implements TrnFeeReceiptItemAttributes
{
  declare item_id: number;
  declare receipt_id: number;
  declare due_id: number;
  declare amount: number;
  declare late_fee: number;

  declare due?: TrnStudentFeeDue;

  static initModel(sequelize: Sequelize): typeof TrnFeeReceiptItem {
    TrnFeeReceiptItem.init(
      {
        item_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        receipt_id: fk('trn_fee_receipts', 'receipt_id'),
        due_id: fk('trn_student_fee_dues', 'due_id'),
        amount: money(),
        late_fee: money(),
      },
      {
        sequelize,
        modelName: 'TrnFeeReceiptItem',
        tableName: 'trn_fee_receipt_items',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_fee_receipt_items_due', fields: ['due_id'] }],
      },
    );
    return TrnFeeReceiptItem;
  }
}
