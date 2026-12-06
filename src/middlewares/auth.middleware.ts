import { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/environment';
import { HTTP_STATUS } from '../constants/http-status';
import type { RoleName } from '../models';
import { revokedTokenRepository } from '../repositories/revoked-token.repository';
import { userRepository } from '../repositories/user.repository';
import { sessionVersionMatches } from '../services/auth.service';
import { roleService } from '../services/role.service';
import { SignedTokenClaims } from '../types';
import { ApiError, asyncHandler } from '../utils';

const isTokenClaims = (value: unknown): value is SignedTokenClaims => {
  const v = value as Partial<SignedTokenClaims> | null;
  return (
    !!v &&
    typeof v.id === 'number' &&
    typeof v.user_id === 'string' &&
    typeof v.role_id === 'number' &&
    typeof v.name === 'string' &&
    typeof v.ischangepassword === 'boolean' &&
    typeof v.sv === 'string' &&
    typeof v.jti === 'string' &&
    typeof v.exp === 'number'
  );
};

export const PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED';

const verifyToken = (allowPendingPasswordChange: boolean): RequestHandler =>
  asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const [scheme, token, extra] = header.split(' ');
    if (scheme !== 'Bearer' || !token || extra !== undefined) {
      throw ApiError.unauthorized('Authorization token missing');
    }

    let decoded: unknown;
    try {
      decoded = jwt.verify(token, config.jwt.secret, {
        algorithms: ['HS256'],
        issuer: config.jwt.issuer,
        audience: config.jwt.audience,
      });
    } catch (error) {
      throw ApiError.unauthorized(
        error instanceof jwt.TokenExpiredError ? 'Token expired, please log in again' : 'Invalid token',
      );
    }
    if (!isTokenClaims(decoded)) throw ApiError.unauthorized('Invalid token');

    // The token alone isn't trusted for state that can change after it was issued: re-read the user so that a
    // password change, a deactivated user / role / school, or a moved user takes effect immediately.
    // Also reject tokens that were logged out (POST /auth/logout). Both lookups run together.
    const [user, revoked] = await Promise.all([
      userRepository.findByIdWithRelations(decoded.id),
      revokedTokenRepository.isRevoked(decoded.jti),
    ]);
    if (revoked) throw ApiError.unauthorized('You have logged out, please log in again');
    if (!user || user.user_id !== decoded.user_id || !sessionVersionMatches(decoded.sv, user.password)) {
      throw ApiError.unauthorized('Session is no longer valid, please log in again');
    }
    if (user.status !== 'Active' || (user.role && user.role.status !== 'Active') || (user.school && user.school.status !== 'Active')) {
      throw ApiError.forbidden('Your account is not active. Contact the administrator.');
    }

    if (!user.ischangepassword && !allowPendingPasswordChange) {
      throw new ApiError(HTTP_STATUS.FORBIDDEN, 'You must change your password before continuing', {
        code: PASSWORD_CHANGE_REQUIRED,
        action: 'POST /api/v1/auth/change-password',
      });
    }

    req.user = {
      id: user.id,
      user_id: user.user_id,
      name: user.name,
      role_id: user.role_id,
      school_id: user.school_id ?? null,
      ischangepassword: user.ischangepassword,
    };
    req.token = { jti: decoded.jti, expiresAt: new Date(decoded.exp * 1000) };
    next();
  });

/**
 * Requires a valid `Authorization: Bearer <jwt>` header and sets `req.user`.
 * Users who haven't changed their password yet (`ischangepassword` false) are rejected (403 PASSWORD_CHANGE_REQUIRED).
 */
export const authenticate = verifyToken(false);

/** Like `authenticate`, but also lets through users who still have to change their password. */
export const authenticateAllowingPasswordChange = verifyToken(true);

/**
 * Allows the request only if the logged-in user's role is one of `roles`. Use after `authenticate`.
 * `superAdmin` is always allowed, whether or not it is listed.
 */
export const authorize = (...roles: RoleName[]): RequestHandler =>
  asyncHandler(async (req, _res, next) => {
    if (!req.user) throw ApiError.unauthorized();
    if (await roleService.isSuperAdmin(req.user.role_id)) {
      next();
      return;
    }
    const allowedIds = await Promise.all(roles.map((name) => roleService.getRoleIdByName(name)));
    if (!allowedIds.includes(req.user.role_id)) {
      throw ApiError.forbidden('You do not have permission to perform this action');
    }
    next();
  });
