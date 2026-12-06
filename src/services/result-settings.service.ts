/**
 * Per-school result settings: the grade scale and whether parents / students see ranks.
 * A school without a grade scale gets the default 9-point scale the first time it is needed.
 */
import { Transaction } from 'sequelize';
import { sequelize, MstGradeScale, MstResultSettings } from '../models';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import type { SaveResultSettingsInput } from '../validators/marks.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { assertSchoolAccess } from './school-access.service';

/** Default 9-point scale (CBSE style). */
export const DEFAULT_GRADE_SCALE = [
  { min_percent: 91, grade: 'A1', grade_point: 10, remark: 'Outstanding' },
  { min_percent: 81, grade: 'A2', grade_point: 9, remark: 'Excellent' },
  { min_percent: 71, grade: 'B1', grade_point: 8, remark: 'Very good' },
  { min_percent: 61, grade: 'B2', grade_point: 7, remark: 'Good' },
  { min_percent: 51, grade: 'C1', grade_point: 6, remark: 'Above average' },
  { min_percent: 41, grade: 'C2', grade_point: 5, remark: 'Average' },
  { min_percent: 33, grade: 'D', grade_point: 4, remark: 'Pass' },
  { min_percent: 21, grade: 'E1', grade_point: null, remark: 'Needs improvement' },
  { min_percent: 0, grade: 'E2', grade_point: null, remark: 'Needs improvement' },
];

export interface GradeBand {
  min_percent: number;
  grade: string;
  grade_point: number | null;
  remark: string | null;
}

const toBand = (row: MstGradeScale): GradeBand => ({
  min_percent: Number(row.min_percent),
  grade: row.grade,
  grade_point: row.grade_point === null ? null : Number(row.grade_point),
  remark: row.remark,
});

/** The band for a percentage: the highest min_percent at or below it. `scale` sorted high to low. */
export const gradeFor = (scale: GradeBand[], percentage: number): string | null =>
  scale.find((b) => percentage >= b.min_percent)?.grade ?? null;

export const resultSettingsService = {
  /** The school's grade scale, high to low. Creates the default one if the school has none. */
  async gradeScale(schoolId: number, t?: Transaction): Promise<GradeBand[]> {
    let rows = await MstGradeScale.findAll({ where: { school_id: schoolId }, order: [['min_percent', 'DESC']], transaction: t });
    if (rows.length === 0) {
      await MstGradeScale.bulkCreate(
        DEFAULT_GRADE_SCALE.map((b) => ({ school_id: schoolId, ...b })),
        { transaction: t, ignoreDuplicates: true },
      );
      rows = await MstGradeScale.findAll({ where: { school_id: schoolId }, order: [['min_percent', 'DESC']], transaction: t });
    }
    return rows.map(toBand);
  },

  async showRankToFamilies(schoolId: number): Promise<boolean> {
    const row = await MstResultSettings.findByPk(schoolId);
    return !!row?.show_rank_to_families;
  },

  async getResultSettings(headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, 'You can only manage results of your own school');
    return {
      show_rank_to_families: await resultSettingsService.showRankToFamilies(school.school_id),
      grade_scale: await resultSettingsService.gradeScale(school.school_id),
    };
  },

  /**
   * Changes the grade scale (the list sent replaces it) and / or whether families see ranks. A new scale applies to
   * results calculated from now on (locking, corrections); results already locked keep their grades.
   */
  async saveResultSettings(input: SaveResultSettingsInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor, 'You can only manage results of your own school');
    await sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      if (input.show_rank_to_families !== undefined) {
        await MstResultSettings.upsert(
          { school_id: school.school_id, show_rank_to_families: input.show_rank_to_families, updated_by: actor.id },
          { transaction: t },
        );
      }
      if (input.grade_scale) {
        await MstGradeScale.destroy({ where: { school_id: school.school_id }, transaction: t });
        await MstGradeScale.bulkCreate(
          input.grade_scale.map((b) => ({
            school_id: school.school_id,
            min_percent: b.min_percent,
            grade: b.grade.toUpperCase(),
            grade_point: b.grade_point ?? null,
            remark: b.remark ?? null,
            updated_by: actor.id,
          })),
          { transaction: t },
        );
      }
    });
    return resultSettingsService.getResultSettings(headers, actor);
  },
};
