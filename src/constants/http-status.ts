/**
 * Single source of truth for the HTTP status codes this API sends.
 * Always use these instead of numeric literals, e.g. `res.status(HTTP_STATUS.CREATED)`.
 */
export const HTTP_STATUS = {
  // 2xx Success
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,

  // 4xx Client errors
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,

  // 5xx Server errors
  INTERNAL_SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type HttpStatusCode = (typeof HTTP_STATUS)[keyof typeof HTTP_STATUS];

/** True for 4xx codes. */
export const isClientError = (code: number): boolean =>
  code >= HTTP_STATUS.BAD_REQUEST && code < HTTP_STATUS.INTERNAL_SERVER_ERROR;

/** True for 5xx codes. */
export const isServerError = (code: number): boolean => code >= HTTP_STATUS.INTERNAL_SERVER_ERROR;
