export interface ApiSuccessResponse<T = unknown> {
  success: true;
  message: string;
  data?: T;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  errors?: unknown;
  stack?: string;
}

export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

/** Claims stored in the JWT issued by POST /api/v1/auth/login. */
export interface AuthTokenPayload {
  /** mst_users.id */
  id: number;
  user_id: string;
  name: string;
  role_id: number;
  school_id: number | null;
  /** true once the user has changed their generated password. */
  ischangepassword: boolean;
}

/** Claims inside the JWT: the user claims plus `sv`, a fingerprint of the password hash used to revoke old tokens. */
export interface AuthTokenClaims extends AuthTokenPayload {
  sv: string;
}

/** Claims added by jsonwebtoken when the token is signed. */
export interface SignedTokenClaims extends AuthTokenClaims {
  /** Unique token id: what POST /auth/logout revokes. */
  jti: string;
  /** Expiry, seconds since the epoch. */
  exp: number;
}

/** The token used for the current request (set by `authenticate`). */
export interface RequestToken {
  jti: string;
  expiresAt: Date;
}
