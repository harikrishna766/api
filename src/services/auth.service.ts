import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import { config } from '../config/environment';
import type { MstUser } from '../models';
import { revokedTokenRepository } from '../repositories/revoked-token.repository';
import { userRepository } from '../repositories/user.repository';
import { AuthTokenClaims, AuthTokenPayload, RequestToken } from '../types';
import { ApiError, logger } from '../utils';
import { passwordHasher } from '../utils/password-hasher';
import type { ChangePasswordInput, LoginInput } from '../validators/auth.validator';

export const PASSWORD_SALT_ROUNDS = config.security.bcryptSaltRounds;

// Compared against when the user does not exist, so both cases take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', PASSWORD_SALT_ROUNDS);

const expiresInSeconds = (value: string): number => {
  const match = /^(\d+)([smhd]?)$/.exec(value);
  if (!match) return 3600;
  const n = Number(match[1]);
  const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[match[2] as '' | 's' | 'm' | 'h' | 'd'];
  return n * unit;
};

/** Runs on a worker thread (see utils/password-hasher), so it doesn't block other requests. */
export const hashPassword = (plain: string): Promise<string> => passwordHasher.hash(plain, PASSWORD_SALT_ROUNDS);

/**
 * Short fingerprint of the stored password hash, put in the token as `sv`. When the password changes the
 * fingerprint changes, so every token issued before that is rejected by `authenticate`.
 */
export const sessionVersion = (passwordHash: string): string =>
  createHmac('sha256', config.jwt.secret).update(passwordHash).digest('base64url').slice(0, 22);

export const sessionVersionMatches = (claim: string, passwordHash: string): boolean => {
  const expected = Buffer.from(sessionVersion(passwordHash));
  const actual = Buffer.from(claim);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const issueToken = (user: MstUser, ischangepassword: boolean, passwordHash: string = user.password) => {
  const payload: AuthTokenClaims = {
    id: user.id,
    user_id: user.user_id,
    name: user.name,
    role_id: user.role_id,
    school_id: user.school_id,
    ischangepassword,
    sv: sessionVersion(passwordHash),
  };
  const expiresIn = expiresInSeconds(config.jwt.expiresIn);
  const signOptions: SignOptions = {
    algorithm: 'HS256',
    expiresIn,
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    // Unique id per token, so POST /auth/logout can revoke just this one.
    jwtid: randomUUID(),
  };
  return { token: jwt.sign(payload, config.jwt.secret, signOptions) };
};

const assertCanSignIn = (user: MstUser): void => {
  if (user.school && user.school.status !== 'Active') {
    throw ApiError.forbidden('Your school is inactive. Please contact the administrator.');
  }
  if (user.status === 'InActive') throw ApiError.forbidden('Your account is inactive. Please contact the administrator.');
  if (user.status !== 'Active') throw ApiError.forbidden(`Your account is on ${user.status}. Please contact the administrator.`);
  if (user.role && user.role.status !== 'Active') throw ApiError.forbidden('Your role is inactive. Please contact the administrator.');
};

export const authService = {
  async login({ user_id, password }: LoginInput, meta: { ip?: string } = {}) {
    const user = await userRepository.findByUserIdWithRelations(user_id);
    const passwordOk = await passwordHasher.compare(password, user?.password ?? DUMMY_HASH);

    if (!user || !passwordOk) {
      logger.warn(`Failed login for user_id="${user_id.slice(0, 100)}" ip=${meta.ip ?? 'unknown'}`);
      throw ApiError.unauthorized('Invalid user ID or password');
    }
    assertCanSignIn(user);

    await userRepository.updateLastLogin(user.id);

    return {
      ...issueToken(user, user.ischangepassword),
      ischangepassword: user.ischangepassword,
      user: {
        id: user.id,
        user_id: user.user_id,
        name: user.name,
        role_id: user.role_id,
        role_name: user.role?.role_name ?? null,
        school_id: user.school_id,
        school_code: user.school?.school_code ?? null,
        ischangepassword: user.ischangepassword,
      },
    };
  },

  /**
   * Revokes the token used for this request (this device only). Other sessions of the user stay logged in.
   * Also clears out revoked-token rows that have expired anyway.
   */
  async logout(actor: AuthTokenPayload, token: RequestToken): Promise<void> {
    await revokedTokenRepository.revoke(token.jti, actor.id, token.expiresAt);
    const removed = await revokedTokenRepository.deleteExpired().catch((err) => {
      logger.warn('Could not delete expired revoked tokens', (err as Error).message);
      return 0;
    });
    logger.info(`Logout user_id="${actor.user_id}"${removed ? ` (cleared ${removed} expired revoked token(s))` : ''}`);
  },

  /** Verifies the current password, stores the new one, sets `ischangepassword` to true and returns a fresh token. */
  async changePassword(actor: AuthTokenPayload, { current_password, new_password }: ChangePasswordInput) {
    const user = await userRepository.findById(actor.id);
    if (!user) throw ApiError.unauthorized('User no longer exists');
    assertCanSignIn(user);

    if (!(await passwordHasher.compare(current_password, user.password))) {
      throw ApiError.badRequest('Validation failed', [
        { field: 'current_password', message: 'current_password is incorrect' },
      ]);
    }

    const newHash = await hashPassword(new_password);
    await userRepository.updatePassword(user.id, newHash);
    logger.info(`Password changed for user_id="${user.user_id}"; earlier tokens are now revoked`);

    return { ...issueToken(user, true, newHash), ischangepassword: true };
  },
};
