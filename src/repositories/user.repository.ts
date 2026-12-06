import { QueryTypes, Transaction } from 'sequelize';
import { sequelize, MstRole, MstSchool, MstUser, MstUserCreationAttributes, MstUserStatus } from '../models';

export const userRepository = {
  /** Includes role and school; used by login. */
  findByUserIdWithRelations(userId: string): Promise<MstUser | null> {
    return MstUser.findOne({
      where: { user_id: userId },
      include: [
        { model: MstRole, as: 'role', attributes: ['role_id', 'role_name', 'status'] },
        { model: MstSchool, as: 'school', attributes: ['school_id', 'school_code', 'school_name', 'status'] },
      ],
    });
  },

  async existsByUserId(userId: string, transaction?: Transaction): Promise<boolean> {
    const count = await MstUser.count({ where: { user_id: userId }, transaction });
    return count > 0;
  },

  create(data: MstUserCreationAttributes, transaction?: Transaction): Promise<MstUser> {
    return MstUser.create(data, { transaction });
  },

  /** Includes role and school status; used on every authenticated request. */
  findByIdWithRelations(id: number): Promise<MstUser | null> {
    return MstUser.findByPk(id, {
      include: [
        { model: MstRole, as: 'role', attributes: ['role_id', 'role_name', 'status'] },
        { model: MstSchool, as: 'school', attributes: ['school_id', 'school_code', 'status'] },
      ],
    });
  },

  findById(id: number, transaction?: Transaction): Promise<MstUser | null> {
    return MstUser.findByPk(id, {
      transaction,
      include: [{ model: MstSchool, as: 'school', attributes: ['school_id', 'school_code', 'status'] }],
    });
  },

  async updatePassword(id: number, passwordHash: string): Promise<void> {
    await MstUser.update({ password: passwordHash, ischangepassword: true }, { where: { id } });
  },

  async updateLastLogin(id: number): Promise<void> {
    await MstUser.update({ lastlogin: new Date() }, { where: { id } });
  },

  /** Keeps a parent / staff login's name, email (and, for staff, role) in step with its record. */
  async updateProfileById(
    id: number,
    changes: { name?: string; emailid?: string; role_id?: number },
    transaction?: Transaction,
  ): Promise<void> {
    if (Object.keys(changes).length === 0) return;
    await MstUser.update(changes, { where: { id }, transaction });
  },

  /** Sets the login's status, but only when it is currently `from` (so e.g. a `Hold` login is never touched). */
  async updateStatusById(id: number, to: MstUserStatus, from: MstUserStatus, transaction?: Transaction): Promise<void> {
    await MstUser.update({ status: to }, { where: { id, status: from }, transaction });
  },

  /**
   * Highest sequence number used in user_ids that start with `prefix` ("HPS001PA0007" -> 7), 0 if none.
   * Call inside a transaction that has locked the school row, so two saves can't get the same number.
   */
  async maxUserIdSequence(prefix: string, transaction: Transaction): Promise<number> {
    const [row] = await sequelize.query<{ max_seq: number | string | null }>(
      `SELECT MAX(CAST(SUBSTRING(user_id, :start) AS UNSIGNED)) AS max_seq
         FROM mst_users
        WHERE user_id LIKE :pattern
          AND SUBSTRING(user_id, :start) REGEXP '^[0-9]+$'`,
      { replacements: { start: prefix.length + 1, pattern: `${prefix}%` }, type: QueryTypes.SELECT, transaction },
    );
    return Number(row?.max_seq ?? 0);
  },

  /**
   * Updates the login with this user_id AND role (e.g. a student login, user_id = st_registration_no). The role
   * check matters: parent logins migrated from the old layout can also have a registration number as user_id.
   */
  async updateByUserIdAndRole(
    userId: string,
    roleId: number,
    changes: { name?: string; emailid?: string },
    transaction?: Transaction,
  ): Promise<void> {
    if (Object.keys(changes).length === 0) return;
    await MstUser.update(changes, { where: { user_id: userId, role_id: roleId }, transaction });
  },

  /** Like updateStatusById, for the login with this user_id AND role. Only changes it when it is currently `from`. */
  async updateStatusByUserIdAndRole(
    userId: string,
    roleId: number,
    to: MstUserStatus,
    from: MstUserStatus,
    transaction?: Transaction,
  ): Promise<void> {
    await MstUser.update({ status: to }, { where: { user_id: userId, role_id: roleId, status: from }, transaction });
  },

  /** Sets emailid on the logins with these user_ids AND this role. */
  async updateEmailOfLogins(userIds: string[], roleId: number, emailid: string, transaction?: Transaction): Promise<void> {
    if (userIds.length === 0) return;
    await MstUser.update({ emailid }, { where: { user_id: userIds, role_id: roleId }, transaction });
  },

  /** One login id or several (one UPDATE). */
  /** The login with this user_id in this school, with its role. */
  findInSchoolByUserId(userId: string, schoolId: number): Promise<MstUser | null> {
    return MstUser.findOne({
      where: { user_id: userId, school_id: schoolId },
      include: [{ model: MstRole, as: 'role', attributes: ['role_id', 'role_name', 'status'] }],
    });
  },

  /**
   * Replaces a generated password: the user must change it again at next login (ischangepassword = false),
   * and isemailsent is reset until the new details are emailed. Older tokens stop working (password changed).
   */
  async resetGeneratedPassword(id: number, passwordHash: string): Promise<void> {
    await MstUser.update({ password: passwordHash, ischangepassword: false, isemailsent: false }, { where: { id } });
  },

  async markEmailSent(id: number | number[]): Promise<void> {
    if (Array.isArray(id) && id.length === 0) return;
    await MstUser.update({ isemailsent: true }, { where: { id } });
  },
};
