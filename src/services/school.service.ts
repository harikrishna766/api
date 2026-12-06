import { Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize, ROLE_NAMES, MstSchool, MstSchoolAttributes } from '../models';
import { schoolRepository } from '../repositories/school.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, generatePassword, logger, randomDigits } from '../utils';
import type { LogoFile, SchoolListQuery, SchoolRegistrationInput, UpdateSchoolInput } from '../validators/school.validator';
import { hashPassword } from './auth.service';
import { locationService } from './location.service';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { fileStorage } from './storage.service';
import { academicYearService } from './academic-year.service';

const MAX_ATTEMPTS = 5;

/** "Nethaji Public School" -> "NPS". Single-word names use their first 3 letters. */
export const schoolCodePrefix = (schoolName: string): string => {
  const words = schoolName
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z]/g, ''))
    .filter(Boolean);
  const initials = words.map((w) => w[0]).join('');
  const prefix = initials.length >= 2 ? initials : (words[0] ?? 'SCH').slice(0, 3);
  return prefix.toUpperCase().slice(0, 10);
};

/** Given existing codes, returns the next free "<PREFIX>NNN" (NPS001, NPS002, ...). */
export const nextSchoolCode = (prefix: string, existingCodes: string[]): string => {
  const pattern = new RegExp(`^${prefix}(\\d+)$`);
  const max = existingCodes.reduce((acc, code) => {
    const m = pattern.exec(code);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  return `${prefix}${String(max + 1).padStart(3, '0')}`;
};

const generateSchoolCode = async (schoolName: string, t: Transaction): Promise<string> => {
  const prefix = schoolCodePrefix(schoolName);
  return nextSchoolCode(prefix, await schoolRepository.findCodesStartingWith(prefix, t));
};

/** "<school_code>AD<4 random digits>", e.g. NPS001AD4821. */
const generateAdminUserId = async (schoolCode: string, t: Transaction): Promise<string> => {
  for (let i = 0; i < 20; i += 1) {
    const candidate = `${schoolCode}AD${randomDigits(4)}`;
    if (!(await userRepository.existsByUserId(candidate, t))) return candidate;
  }
  throw ApiError.internal('Could not generate a unique admin user ID');
};

const isUniqueViolationOn = (error: unknown, column: string): boolean =>
  error instanceof UniqueConstraintError &&
  (error.errors.some((e) => e.path === column) || JSON.stringify(error.fields ?? {}).includes(column));

/** API shape of one school row in the list. */
const toSchoolListItem = (school: MstSchool) => {
  const s = school.get({ plain: true }) as MstSchoolAttributes & {
    state?: { state_name: string };
    district?: { district_name: string };
    city?: { city_name: string };
  };
  return {
    school_id: s.school_id,
    school_code: s.school_code,
    school_name: s.school_name,
    logo: s.logo,
    logo_url: s.logo ? fileStorage.getUrl(s.logo) : null,
    address: s.address,
    state_id: s.state_id,
    state_name: s.state?.state_name ?? null,
    district_id: s.district_id,
    district_name: s.district?.district_name ?? null,
    city_id: s.city_id,
    city_name: s.city?.city_name ?? null,
    pincode: s.pincode,
    school_reg_no: s.school_reg_no,
    banner_text_color: s.banner_text_color,
    banner_background_color: s.banner_background_color,
    school_emailid: s.school_emailid,
    founder_name: s.founder_name,
    founder_phone_no: s.founder_phone_no,
    status: s.status,
    created_on: s.created_on,
    updated_on: s.updated_on,
  };
};

export const schoolService = {
  /** One page of all schools (newest first). superAdmin only — enforced by the route. */
  async getSchools(query: SchoolListQuery) {
    const { rows, count } = await schoolRepository.findPage({
      page: query.page,
      limit: query.limit,
      search: query.search,
      status: query.status,
    });
    return {
      schools: rows.map(toSchoolListItem),
      pagination: {
        page: query.page,
        limit: query.limit,
        total_records: count,
        total_pages: Math.ceil(count / query.limit),
      },
    };
  },

  async registerSchool(input: SchoolRegistrationInput, logo: LogoFile, actor: AuthTokenPayload) {
    const adminRoleId = await roleService.getRoleIdByName(ROLE_NAMES.ADMIN);
    // Before the logo is saved: a bad state / district / city fails fast with nothing to clean up.
    const location = await locationService.assertLocation(input);

    if (input.school_code && (await schoolRepository.existsByCode(input.school_code))) {
      throw ApiError.conflict(`School code "${input.school_code}" already exists`, [
        { field: 'school_code', message: 'School code already exists' },
      ]);
    }

    const storedLogo = await fileStorage.save({
      buffer: logo.buffer,
      folder: 'logos',
      extension: logo.extension,
      contentType: logo.mimetype,
    });

    const plainPassword = generatePassword(10);
    const passwordHash = await hashPassword(plainPassword);

    const createInTransaction = (t: Transaction) =>
      schoolService.createSchoolAndAdmin(input, storedLogo.key, passwordHash, adminRoleId, actor, t);
    let result: Awaited<ReturnType<typeof createInTransaction>> | undefined;

    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS && !result; attempt += 1) {
        try {
          result = await sequelize.transaction((t) => createInTransaction(t));
        } catch (error) {
          const codeClash = isUniqueViolationOn(error, 'school_code');
          const userIdClash = isUniqueViolationOn(error, 'user_id');
          if (codeClash && input.school_code) {
            throw ApiError.conflict(`School code "${input.school_code}" already exists`, [
              { field: 'school_code', message: 'School code already exists' },
            ]);
          }
          // Another registration took the same generated code / user id at the same moment: retry.
          if ((codeClash || userIdClash) && attempt < MAX_ATTEMPTS) continue;
          throw error;
        }
      }
    } catch (error) {
      await fileStorage.delete(storedLogo.key).catch(() => undefined);
      throw error;
    }
    if (!result) throw ApiError.internal('School registration failed');

    const { school, admin } = result;

    const emailSent = await mailService.sendAdminCredentials({
      to: admin.emailid ?? school.school_emailid,
      recipientName: school.founder_name,
      schoolName: school.school_name,
      schoolCode: school.school_code,
      userId: admin.user_id,
      password: plainPassword,
    });
    if (emailSent) {
      await userRepository.markEmailSent(admin.id);
    } else {
      logger.warn(`School ${school.school_code} registered but credentials email was not sent`);
    }

    return {
      school: {
        school_id: school.school_id,
        school_code: school.school_code,
        school_name: school.school_name,
        logo: school.logo,
        logo_url: fileStorage.getUrl(storedLogo.key),
        address: school.address,
        state_id: school.state_id,
        state_name: location.state_name,
        district_id: school.district_id,
        district_name: location.district_name,
        city_id: school.city_id,
        city_name: location.city_name,
        pincode: school.pincode,
        school_reg_no: school.school_reg_no,
        banner_text_color: school.banner_text_color,
        banner_background_color: school.banner_background_color,
        school_emailid: school.school_emailid,
        founder_name: school.founder_name,
        founder_phone_no: school.founder_phone_no,
        status: school.status,
      },
      admin: {
        id: admin.id,
        user_id: admin.user_id,
        role_id: admin.role_id,
        status: admin.status,
        email_sent: emailSent,
        // Only returned when the email failed, so the super admin can pass it on manually.
        ...(emailSent ? {} : { temporary_password: plainPassword }),
      },
    };
  },

  /**
   * One school's details. superAdmin: any school; admin / principal: only their own (others are "not found", so
   * school ids of other schools aren't revealed).
   */
  async getSchool(schoolId: number, actor: AuthTokenPayload) {
    const isSuper = await roleService.isSuperAdmin(actor.role_id);
    if (!isSuper && actor.school_id !== schoolId) throw ApiError.notFound(`School ${schoolId} not found`);
    const school = await schoolRepository.findDetailById(schoolId);
    if (!school) throw ApiError.notFound(`School ${schoolId} not found`);
    return toSchoolListItem(school);
  },

  /**
   * Partial update: only fields sent (and different from what is stored) change.
   *  - superAdmin: any school, any field, including `status` (InActive blocks every login of the school).
   *  - admin: only their own school, and not `status`.
   *  - `school_code` never changes. A new `logo` replaces the old file (deleted after the change is saved).
   *  - State / district / city are re-checked together when any of them changes.
   */
  async updateSchool(schoolId: number, input: UpdateSchoolInput, logo: LogoFile | undefined, actor: AuthTokenPayload) {
    const isSuper = await roleService.isSuperAdmin(actor.role_id);
    if (!isSuper && actor.school_id !== schoolId) throw ApiError.notFound(`School ${schoolId} not found`);
    if (!isSuper && input.status !== undefined) {
      throw ApiError.forbidden('Only the super admin can change a school\'s status');
    }
    const sent = Object.values(input).some((v) => v !== undefined) || !!logo;
    if (!sent) throw ApiError.badRequest('Validation failed', [{ field: 'body', message: 'Send at least one field or a new logo' }]);

    const current = await schoolRepository.findDetailById(schoolId);
    if (!current) throw ApiError.notFound(`School ${schoolId} not found`);
    const changes = Object.fromEntries(
      Object.entries(input).filter(([key, value]) => value !== undefined && value !== (current as unknown as Record<string, unknown>)[key]),
    ) as UpdateSchoolInput;
    if (changes.state_id !== undefined || changes.district_id !== undefined || changes.city_id !== undefined) {
      await locationService.assertLocation({
        state_id: changes.state_id ?? current.state_id,
        district_id: changes.district_id ?? current.district_id,
        city_id: changes.city_id ?? current.city_id,
      });
    }
    if (Object.keys(changes).length === 0 && !logo) {
      return { school: toSchoolListItem(current), changed_fields: [] as string[] };
    }

    const stored = logo
      ? await fileStorage.save({ buffer: logo.buffer, folder: 'logos', extension: logo.extension, contentType: logo.mimetype })
      : null;
    let oldLogo: string | null = null;
    try {
      await sequelize.transaction(async (t) => {
        const row = await schoolRepository.findFullForUpdate(schoolId, t);
        if (!row) throw ApiError.notFound(`School ${schoolId} not found`);
        oldLogo = stored ? row.logo : null;
        await row.update({ ...changes, ...(stored ? { logo: stored.key } : {}), updated_by: actor.id }, { transaction: t });
      });
    } catch (error) {
      if (stored) await fileStorage.delete(stored.key).catch(() => undefined);
      throw error;
    }
    if (oldLogo) {
      await fileStorage.delete(oldLogo).catch((err) => logger.warn(`Could not delete replaced logo ${oldLogo}`, (err as Error).message));
    }
    const changed = [...Object.keys(changes), ...(stored ? ['logo'] : [])];
    logger.info(`School ${current.school_code} updated by "${actor.user_id}": ${changed.join(', ')}`);

    const fresh = await schoolRepository.findDetailById(schoolId);
    return { school: toSchoolListItem(fresh as MstSchool), changed_fields: changed };
  },

  /**
   * Public branding for the login page and the app header: name, logo URL and colours. Only Active schools;
   * anything else is "not found", so the endpoint doesn't reveal which codes exist but are inactive.
   */
  async getSchoolBranding(schoolCode: string) {
    const school = await schoolRepository.findBrandingByCode(schoolCode);
    if (!school || school.status !== 'Active') throw ApiError.notFound('School not found');
    return {
      school_id: school.school_id,
      school_code: school.school_code,
      school_name: school.school_name,
      logo_url: school.logo ? fileStorage.getUrl(school.logo) : null,
      banner_text_color: school.banner_text_color,
      banner_background_color: school.banner_background_color,
    };
  },

  async createSchoolAndAdmin(
    input: SchoolRegistrationInput,
    logoKey: string,
    passwordHash: string,
    adminRoleId: number,
    actor: AuthTokenPayload,
    t: Transaction,
  ) {
    const schoolCode = input.school_code ?? (await generateSchoolCode(input.school_name, t));

    const school = await schoolRepository.create(
      {
        school_code: schoolCode,
        school_name: input.school_name,
        logo: logoKey,
        address: input.address,
        state_id: input.state_id,
        district_id: input.district_id,
        city_id: input.city_id,
        pincode: input.pincode,
        school_reg_no: input.school_reg_no ?? null,
        banner_text_color: input.banner_text_color,
        banner_background_color: input.banner_background_color,
        school_emailid: input.school_emailid,
        founder_name: input.founder_name,
        founder_phone_no: input.founder_phone_no,
        status: 'Active',
        created_by: actor.id,
        updated_by: actor.id,
      },
      t,
    );

    const admin = await userRepository.create(
      {
        user_id: await generateAdminUserId(schoolCode, t),
        password: passwordHash,
        name: input.founder_name,
        emailid: input.school_emailid,
        isemailsent: false,
        ischangepassword: false,
        school_id: school.school_id,
        role_id: adminRoleId,
        status: 'Active',
      },
      t,
    );

    // Every school starts with a current academic year (April-March containing today), so students can be
    // admitted straight away. The school can rename it / change its dates with PUT /updateAcademicYear/:id.
    await academicYearService.createDefaultForSchool(school.school_id, actor.id, t);

    return { school, admin };
  },
};
