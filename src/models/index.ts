import { sequelize } from '../config/database';
import { MstAcademicYear } from './mst-academic-years.model';
import { MstClassSubject, TrnExam, TrnExamClass, TrnExamSchedule, TrnExamScheduleChange } from './exam.model';
import {
  MstFeeHead,
  MstFeeInstallment,
  TrnFeeConcession,
  TrnFeeReceipt,
  TrnFeeReceiptItem,
  TrnFeeStructure,
  TrnFeeStructureItem,
  TrnStudentFeeDue,
} from './fee.model';
import {
  MstBellSchedule,
  MstBellSlot,
  MstClassDaySchedule,
  MstSchoolDay,
  TrnTimetable,
  TrnTimetableChange,
  TrnTimetableEntry,
} from './timetable.model';
import { TrnChatUnanswered } from './chat.model';
import { TrnClassTeacher, TrnClassTeacherChange } from './class-teacher.model';
import { MstGradeScale, MstResultSettings, TrnExamRemark, TrnExamResult, TrnMarksChange, TrnMarksSheet, TrnStudentMark } from './marks.model';
import { MstCity, MstDistrict, MstState } from './mst-locations.model';
import { MstParent } from './mst-parent.model';
import { MstRevokedToken } from './mst-revoked-tokens.model';
import { MstRole } from './mst-roles.model';
import { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';
import { MstSchool } from './mst-schools.model';
import { MstStudent } from './mst-student.model';
import { MstDepartment, MstSchoolSubject, MstTeacherRole } from './mst-school-masters.model';
import { MstStaff, MstStaffSubjectMapping } from './mst-staff.model';
import { MstUser } from './mst-users.model';
import { TrnStudentClass, TrnStudentSectionChange } from './trn-student-class.model';

MstRole.initModel(sequelize);
MstSchool.initModel(sequelize);
MstUser.initModel(sequelize);
MstRevokedToken.initModel(sequelize);
MstState.initModel(sequelize);
MstDistrict.initModel(sequelize);
MstCity.initModel(sequelize);
MstParent.initModel(sequelize);
MstStudent.initModel(sequelize);
MstSchlClass.initModel(sequelize);
MstSchlClassSection.initModel(sequelize);
MstDepartment.initModel(sequelize);
MstTeacherRole.initModel(sequelize);
MstSchoolSubject.initModel(sequelize);
MstAcademicYear.initModel(sequelize);
TrnStudentClass.initModel(sequelize);
TrnStudentSectionChange.initModel(sequelize);
MstClassSubject.initModel(sequelize);
TrnExam.initModel(sequelize);
TrnExamClass.initModel(sequelize);
TrnExamSchedule.initModel(sequelize);
TrnExamScheduleChange.initModel(sequelize);
MstResultSettings.initModel(sequelize);
MstGradeScale.initModel(sequelize);
TrnMarksSheet.initModel(sequelize);
TrnStudentMark.initModel(sequelize);
TrnExamRemark.initModel(sequelize);
TrnExamResult.initModel(sequelize);
TrnMarksChange.initModel(sequelize);
MstFeeHead.initModel(sequelize);
MstFeeInstallment.initModel(sequelize);
TrnFeeStructure.initModel(sequelize);
TrnFeeStructureItem.initModel(sequelize);
TrnStudentFeeDue.initModel(sequelize);
TrnFeeConcession.initModel(sequelize);
TrnFeeReceipt.initModel(sequelize);
TrnFeeReceiptItem.initModel(sequelize);
MstStaff.initModel(sequelize);
MstStaffSubjectMapping.initModel(sequelize);
MstBellSchedule.initModel(sequelize);
MstBellSlot.initModel(sequelize);
MstSchoolDay.initModel(sequelize);
MstClassDaySchedule.initModel(sequelize);
TrnTimetable.initModel(sequelize);
TrnTimetableEntry.initModel(sequelize);
TrnTimetableChange.initModel(sequelize);
TrnChatUnanswered.initModel(sequelize);
TrnClassTeacher.initModel(sequelize);
TrnClassTeacherChange.initModel(sequelize);

MstUser.belongsTo(MstRole, { foreignKey: 'role_id', targetKey: 'role_id', as: 'role' });
MstRole.hasMany(MstUser, { foreignKey: 'role_id', sourceKey: 'role_id', as: 'users' });
MstUser.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstSchool.hasMany(MstUser, { foreignKey: 'school_id', sourceKey: 'school_id', as: 'users' });

MstDistrict.belongsTo(MstState, { foreignKey: 'state_id', targetKey: 'state_id', as: 'state' });
MstState.hasMany(MstDistrict, { foreignKey: 'state_id', sourceKey: 'state_id', as: 'districts' });
MstCity.belongsTo(MstDistrict, { foreignKey: 'district_id', targetKey: 'district_id', as: 'district' });
MstDistrict.hasMany(MstCity, { foreignKey: 'district_id', sourceKey: 'district_id', as: 'cities' });
MstCity.belongsTo(MstState, { foreignKey: 'state_id', targetKey: 'state_id', as: 'state' });

MstSchool.belongsTo(MstState, { foreignKey: 'state_id', targetKey: 'state_id', as: 'state' });
MstSchool.belongsTo(MstDistrict, { foreignKey: 'district_id', targetKey: 'district_id', as: 'district' });
MstSchool.belongsTo(MstCity, { foreignKey: 'city_id', targetKey: 'city_id', as: 'city' });
MstParent.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstParent.belongsTo(MstUser, { foreignKey: 'user_id', targetKey: 'id', as: 'user' });
MstParent.hasMany(MstStudent, { foreignKey: 'parent_id', sourceKey: 'parent_id', as: 'students' });
MstStudent.belongsTo(MstParent, { foreignKey: 'parent_id', targetKey: 'parent_id', as: 'parent' });
MstStudent.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstStudent.belongsTo(MstState, { foreignKey: 'state_id', targetKey: 'state_id', as: 'state' });
MstStudent.belongsTo(MstDistrict, { foreignKey: 'district_id', targetKey: 'district_id', as: 'district' });
MstStudent.belongsTo(MstCity, { foreignKey: 'city_id', targetKey: 'city_id', as: 'city' });
MstDepartment.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstTeacherRole.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstSchoolSubject.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });

MstSchlClass.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstSchlClass.hasMany(MstSchlClassSection, { foreignKey: 'class_id', sourceKey: 'class_id', as: 'sections' });
MstSchlClassSection.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });

MstAcademicYear.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstStudent.belongsTo(MstSchlClass, { foreignKey: 'join_class_id', targetKey: 'class_id', as: 'joinClass' });
MstStudent.belongsTo(MstSchlClass, { foreignKey: 'current_class_id', targetKey: 'class_id', as: 'currentClass' });
MstStudent.belongsTo(MstSchlClassSection, {
  foreignKey: 'current_section_id',
  targetKey: 'section_id',
  as: 'currentSection',
});
TrnStudentClass.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnStudentClass.belongsTo(MstAcademicYear, {
  foreignKey: 'academic_year_id',
  targetKey: 'academic_year_id',
  as: 'academicYear',
});
TrnStudentClass.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnStudentClass.belongsTo(MstSchlClassSection, { foreignKey: 'section_id', targetKey: 'section_id', as: 'section' });
TrnStudentSectionChange.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnStudentSectionChange.belongsTo(MstAcademicYear, {
  foreignKey: 'academic_year_id',
  targetKey: 'academic_year_id',
  as: 'academicYear',
});
TrnStudentSectionChange.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnStudentSectionChange.belongsTo(MstSchlClassSection, {
  foreignKey: 'from_section_id',
  targetKey: 'section_id',
  as: 'fromSection',
});
TrnStudentSectionChange.belongsTo(MstSchlClassSection, {
  foreignKey: 'to_section_id',
  targetKey: 'section_id',
  as: 'toSection',
});

MstClassSubject.belongsTo(MstSchoolSubject, { foreignKey: 'subject_id', targetKey: 'subject_id', as: 'subject' });
TrnExam.hasMany(TrnExamClass, { foreignKey: 'exam_id', sourceKey: 'exam_id', as: 'examClasses' });
TrnExamClass.belongsTo(TrnExam, { foreignKey: 'exam_id', targetKey: 'exam_id', as: 'exam' });
TrnExamClass.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnExamSchedule.belongsTo(TrnExam, { foreignKey: 'exam_id', targetKey: 'exam_id', as: 'exam' });
TrnExamSchedule.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnExamSchedule.belongsTo(MstSchoolSubject, { foreignKey: 'subject_id', targetKey: 'subject_id', as: 'subject' });
TrnExamSchedule.hasMany(TrnExamScheduleChange, { foreignKey: 'schedule_id', sourceKey: 'schedule_id', as: 'changes' });
TrnStudentMark.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnExamRemark.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnExamResult.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnFeeStructure.hasMany(TrnFeeStructureItem, { foreignKey: 'structure_id', sourceKey: 'structure_id', as: 'items' });
TrnFeeStructureItem.belongsTo(MstFeeHead, { foreignKey: 'fee_head_id', targetKey: 'fee_head_id', as: 'head' });
TrnFeeStructureItem.belongsTo(MstFeeInstallment, { foreignKey: 'installment_id', targetKey: 'installment_id', as: 'installment' });
TrnStudentFeeDue.belongsTo(MstFeeHead, { foreignKey: 'fee_head_id', targetKey: 'fee_head_id', as: 'head' });
TrnStudentFeeDue.belongsTo(MstFeeInstallment, { foreignKey: 'installment_id', targetKey: 'installment_id', as: 'installment' });
TrnStudentFeeDue.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnFeeConcession.belongsTo(MstFeeHead, { foreignKey: 'fee_head_id', targetKey: 'fee_head_id', as: 'head' });
TrnFeeReceipt.hasMany(TrnFeeReceiptItem, { foreignKey: 'receipt_id', sourceKey: 'receipt_id', as: 'items' });
TrnFeeReceipt.belongsTo(MstStudent, { foreignKey: 'student_id', targetKey: 'id', as: 'student' });
TrnFeeReceiptItem.belongsTo(TrnStudentFeeDue, { foreignKey: 'due_id', targetKey: 'due_id', as: 'due' });
MstStaff.belongsTo(MstSchool, { foreignKey: 'school_id', targetKey: 'school_id', as: 'school' });
MstStaff.belongsTo(MstUser, { foreignKey: 'user_id', targetKey: 'id', as: 'user' });
MstStaff.belongsTo(MstDepartment, { foreignKey: 'department_id', targetKey: 'department_id', as: 'department' });
MstStaff.belongsTo(MstTeacherRole, { foreignKey: 'teacher_role_id', targetKey: 'teacher_role_id', as: 'designation' });
MstStaff.belongsTo(MstSchlClass, { foreignKey: 'class_teacher_class_id', targetKey: 'class_id', as: 'classTeacherClass' });
MstStaff.belongsTo(MstSchlClassSection, {
  foreignKey: 'class_teacher_section_id',
  targetKey: 'section_id',
  as: 'classTeacherSection',
});
MstStaff.belongsTo(MstState, { foreignKey: 'state_id', targetKey: 'state_id', as: 'state' });
MstStaff.belongsTo(MstDistrict, { foreignKey: 'district_id', targetKey: 'district_id', as: 'district' });
MstStaff.belongsTo(MstCity, { foreignKey: 'city_id', targetKey: 'city_id', as: 'city' });
TrnClassTeacher.belongsTo(MstStaff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'staff' });
TrnClassTeacher.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnClassTeacher.belongsTo(MstSchlClassSection, { foreignKey: 'section_id', targetKey: 'section_id', as: 'section' });
MstStaff.hasMany(TrnClassTeacher, { foreignKey: 'staff_id', sourceKey: 'staff_id', as: 'classTeacherOf' });
MstStaff.hasMany(MstStaffSubjectMapping, { foreignKey: 'staff_id', sourceKey: 'staff_id', as: 'subjectMappings' });
MstStaffSubjectMapping.belongsTo(MstStaff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'staff' });
MstStaffSubjectMapping.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
MstStaffSubjectMapping.belongsTo(MstSchlClassSection, { foreignKey: 'section_id', targetKey: 'section_id', as: 'section' });
MstStaffSubjectMapping.belongsTo(MstSchoolSubject, { foreignKey: 'subject_id', targetKey: 'subject_id', as: 'subject' });
MstBellSchedule.hasMany(MstBellSlot, { foreignKey: 'schedule_id', sourceKey: 'schedule_id', as: 'slots' });
TrnTimetable.belongsTo(MstSchlClass, { foreignKey: 'class_id', targetKey: 'class_id', as: 'class' });
TrnTimetable.belongsTo(MstSchlClassSection, { foreignKey: 'section_id', targetKey: 'section_id', as: 'section' });
TrnTimetable.hasMany(TrnTimetableEntry, { foreignKey: 'timetable_id', sourceKey: 'timetable_id', as: 'entries' });
TrnTimetableEntry.belongsTo(TrnTimetable, { foreignKey: 'timetable_id', targetKey: 'timetable_id', as: 'timetable' });
TrnTimetableEntry.belongsTo(MstBellSlot, { foreignKey: 'slot_id', targetKey: 'slot_id', as: 'slot' });
TrnTimetableEntry.belongsTo(MstSchoolSubject, { foreignKey: 'subject_id', targetKey: 'subject_id', as: 'subject' });
TrnTimetableEntry.belongsTo(MstStaff, { foreignKey: 'staff_id', targetKey: 'staff_id', as: 'staff' });

export {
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
};
export { CLASS_TEACHER_ACTIONS } from './class-teacher.model';
export type { ClassTeacherAction } from './class-teacher.model';
export { SLOT_TYPES, TIMETABLE_STATUSES, DAY_NAMES } from './timetable.model';
export type { SlotType, TimetableStatus } from './timetable.model';
export {
  FEE_HEAD_TYPES,
  FEE_STATUSES,
  LATE_FEE_TYPES,
  DUE_STATUSES,
  CONCESSION_TYPES,
  CONCESSION_MODES,
  PAYMENT_MODES,
} from './fee.model';
export type { FeeHeadType, LateFeeType, DueStatus, ConcessionType, ConcessionMode, PaymentMode } from './fee.model';
export { MARKS_SHEET_STATUSES, MARK_ATTENDANCE, EXAM_RESULTS } from './marks.model';
export type { MarksSheetStatus, MarkAttendance, ExamResult } from './marks.model';
export { RESULTS_STATUSES } from './exam.model';
export type { ResultsStatus } from './exam.model';
export { EXAM_TYPES, EXAM_STATUSES, PAPER_STATUSES, PAPER_CHANGE_TYPES } from './exam.model';
export type {
  MstClassSubjectAttributes,
  MstClassSubjectCreationAttributes,
  ExamType,
  ExamStatus,
  PaperStatus,
  PaperChangeType,
  TrnExamAttributes,
  TrnExamCreationAttributes,
  TrnExamClassAttributes,
  TrnExamClassCreationAttributes,
  TrnExamScheduleAttributes,
  TrnExamScheduleCreationAttributes,
  TrnExamScheduleChangeAttributes,
  TrnExamScheduleChangeCreationAttributes,
} from './exam.model';
export { MST_ACADEMIC_YEAR_STATUSES } from './mst-academic-years.model';
export type {
  MstAcademicYearAttributes,
  MstAcademicYearCreationAttributes,
  MstAcademicYearStatus,
} from './mst-academic-years.model';
export { STUDENT_CLASS_STATUSES, SECTION_CHANGE_REASONS } from './trn-student-class.model';
export type {
  TrnStudentClassAttributes,
  TrnStudentClassCreationAttributes,
  StudentClassStatus,
  TrnStudentSectionChangeAttributes,
  TrnStudentSectionChangeCreationAttributes,
  SectionChangeReason,
} from './trn-student-class.model';
export { MST_SCHL_CLASS_STATUSES } from './mst-schl-classes.model';
export type {
  MstSchlClassAttributes,
  MstSchlClassCreationAttributes,
  MstSchlClassSectionAttributes,
  MstSchlClassSectionCreationAttributes,
  MstSchlClassStatus,
} from './mst-schl-classes.model';
export { MST_USER_STATUSES } from './mst-users.model';
export { MST_ROLE_STATUSES, ROLE_NAMES, DEFAULT_ROLES } from './mst-roles.model';
export { MST_SCHOOL_STATUSES } from './mst-schools.model';
export { MST_LOCATION_STATUSES, MST_STATE_TYPES } from './mst-locations.model';
export { MST_STUDENT_STATUSES, GENDERS, BLOOD_GROUPS } from './mst-student.model';
export { MST_MASTER_STATUSES } from './mst-school-masters.model';
export { MST_STAFF_STATUSES, MARITAL_STATUSES } from './mst-staff.model';
export type {
  MstStaffAttributes,
  MstStaffCreationAttributes,
  MstStaffStatus,
  MaritalStatus,
  MstStaffSubjectMappingAttributes,
  MstStaffSubjectMappingCreationAttributes,
} from './mst-staff.model';
export type { MstUserAttributes, MstUserCreationAttributes, MstUserStatus } from './mst-users.model';
export type { MstRoleAttributes, MstRoleCreationAttributes, MstRoleStatus, RoleName } from './mst-roles.model';
export type { MstSchoolAttributes, MstSchoolCreationAttributes, MstSchoolStatus } from './mst-schools.model';
export type {
  MstStateAttributes,
  MstStateCreationAttributes,
  MstDistrictAttributes,
  MstDistrictCreationAttributes,
  MstCityAttributes,
  MstCityCreationAttributes,
  MstLocationStatus,
  MstStateType,
} from './mst-locations.model';
export type { MstParentAttributes, MstParentCreationAttributes } from './mst-parent.model';
export type {
  MstStudentAttributes,
  MstStudentCreationAttributes,
  MstStudentStatus,
  Gender,
  BloodGroup,
} from './mst-student.model';
export type {
  MstMasterStatus,
  MstDepartmentAttributes,
  MstDepartmentCreationAttributes,
  MstTeacherRoleAttributes,
  MstTeacherRoleCreationAttributes,
  MstSchoolSubjectAttributes,
  MstSchoolSubjectCreationAttributes,
} from './mst-school-masters.model';
