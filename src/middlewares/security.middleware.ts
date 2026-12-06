import { randomUUID } from 'crypto';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator, Options } from 'express-rate-limit';
import { config } from '../config/environment';
import { HTTP_STATUS } from '../constants/http-status';
import { ApiErrorResponse } from '../types';
import { logger } from '../utils';

/**
 * Security headers. This is a JSON API, so the CSP blocks everything: no page served from here
 * should ever run scripts, load resources or be framed.
 */
export const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  // Logos under /uploads/logos are shown by the front end, which may run on another origin.
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  xFrameOptions: { action: 'deny' },
  hsts: config.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
});

const allowAnyOrigin = config.security.corsOrigins.includes('*');

const corsOptions: CorsOptions = {
  origin: allowAnyOrigin
    ? true
    : (origin, callback) => {
        // No Origin header: server-to-server calls, curl, mobile apps. CORS only governs browsers.
        if (!origin || config.security.corsOrigins.includes(origin)) callback(null, true);
        else callback(null, false);
      },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'school_id', 'school_code', 'X-Request-Id'],
  exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After', 'Content-Disposition'],
  // Auth uses the Authorization header, not cookies.
  credentials: false,
  maxAge: 600,
};

export const corsMiddleware = cors(corsOptions);

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Gives every request an ID (kept from a well-formed `X-Request-Id` header, else generated) and echoes it back. */
export const requestId: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const incoming = req.get('x-request-id');
  const id = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
};

/** API responses hold personal data (students, Aadhaar numbers, tokens): never let browsers or proxies cache them. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
};

const tooManyRequests =
  (message: string): Options['handler'] =>
  (req, res, _next, options) => {
    logger.warn(`Rate limit hit: ${req.method} ${req.originalUrl} ip=${req.ip ?? 'unknown'} id=${req.id ?? '-'}`);
    const body: ApiErrorResponse = { success: false, message };
    res.status(options.statusCode).json(body);
  };

// Note: counters live in process memory. When running several instances, plug in a shared store
// (e.g. rate-limit-redis) so the limits apply across all of them.
const baseOptions: Partial<Options> = {
  windowMs: config.security.rateLimitWindowMs,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
};

/** General limit for every /api route, per client IP. */
export const apiRateLimiter = rateLimit({
  ...baseOptions,
  limit: config.security.rateLimitMax,
  handler: tooManyRequests('Too many requests, please try again later'),
});

/** Brute-force protection for login, per client IP. Successful logins don't count. */
export const loginIpRateLimiter = rateLimit({
  ...baseOptions,
  limit: config.security.loginRateLimitMax * 3,
  skipSuccessfulRequests: true,
  handler: tooManyRequests('Too many login attempts, please try again later'),
});

/**
 * Brute-force protection for one account, whichever IPs the attempts come from.
 * Runs after body parsing; requests without a user_id fall back to the IP.
 */
export const loginAccountRateLimiter = rateLimit({
  ...baseOptions,
  limit: config.security.loginRateLimitMax,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const userId = (req.body as { user_id?: unknown } | undefined)?.user_id;
    return typeof userId === 'string' && userId.trim()
      ? `user:${userId.trim().toLowerCase()}`
      : `ip:${ipKeyGenerator(req.ip ?? '')}`;
  },
  handler: tooManyRequests('Too many failed login attempts for this account, please try again later'),
});

/** Limits current-password guessing through change-password, per logged-in user. */
export const changePasswordRateLimiter = rateLimit({
  ...baseOptions,
  limit: config.security.loginRateLimitMax,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`),
  handler: tooManyRequests('Too many password change attempts, please try again later'),
});
