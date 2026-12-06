import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const boolFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  DB_HOST: z.string().min(1, 'DB_HOST is required'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_NAME: z
    .string()
    .min(1, 'DB_NAME is required')
    .regex(/^[A-Za-z0-9_]+$/, 'DB_NAME may contain only letters, digits and underscores'),
  DB_USER: z.string().min(1, 'DB_USER is required'),
  DB_PASSWORD: z.string().default(''),
  DB_DIALECT: z.literal('mysql', { error: 'DB_DIALECT must be "mysql"' }),
  /** TLS to the database (required by cloud MySQL such as TiDB Cloud, PlanetScale, Azure). */
  DB_SSL: boolFromString,
  /** Optional CA certificate file for DB_SSL (default: the system's trusted CAs). */
  DB_SSL_CA: z.string().optional(),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().regex(/^\d+[smhd]?$/, 'JWT_EXPIRES_IN must look like 3600, 60m or 1h').default('1h'),
  JWT_ISSUER: z.string().min(1).default('school-api-management'),
  JWT_AUDIENCE: z.string().min(1).default('school-api-clients'),

  // Security
  // Comma-separated list of browser origins allowed by CORS, e.g. "https://app.example.com,https://admin.example.com".
  // "*" allows any origin (development only; rejected in production).
  CORS_ORIGINS: z.string().default('*'),
  // Express "trust proxy" setting. Set to the number of proxies in front of the app (e.g. 1 behind Nginx / a load
  // balancer) so rate limiting sees the real client IP. "false" when clients connect directly.
  TRUST_PROXY: z
    .string()
    .default('false')
    .transform((v): boolean | number | string => (v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v)),
  RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  SMTP_HOST: z.string().min(1, 'SMTP_HOST is required'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: boolFromString,
  SMTP_USER: z.string().min(1, 'SMTP_USER is required'),
  SMTP_PASSWORD: z.string().min(1, 'SMTP_PASSWORD is required'),
  MAIL_FROM: z.string().min(1).optional(),

  UPLOAD_DIR: z.string().min(1).default('uploads'),
  PUBLIC_BASE_URL: z.url().default('http://localhost:5000'),
  MAX_LOGO_SIZE_MB: z.coerce.number().positive().max(20).default(2),
  MAX_STUDENT_FILE_SIZE_MB: z.coerce.number().positive().max(20).default(2),
  // Excel bulk uploads (departments, teacher roles, subjects)
  MAX_BULK_FILE_SIZE_MB: z.coerce.number().positive().max(20).default(5),
  MAX_BULK_ROWS: z.coerce.number().int().positive().max(10000).default(1000),
  // Each student row creates up to two logins (bcrypt, ~0.15 s each on the worker pool), so files are kept smaller:
  // 100 rows take about 30 s.
  MAX_STUDENT_BULK_ROWS: z.coerce.number().int().positive().max(1000).default(100),
  // Each staff row creates one login (one bcrypt hash), so twice the student limit takes about the same time.
  MAX_STAFF_BULK_ROWS: z.coerce.number().int().positive().max(1000).default(200),
  MAX_STAFF_PHOTO_SIZE_MB: z.coerce.number().positive().max(20).default(2),

  // Daily log files (info-YYYY-MM-DD.log, error-YYYY-MM-DD.log); older files are deleted automatically.
  LOG_DIR: z.string().min(1).default('logs'),
  LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  LOG_TO_FILE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // Only used by `npm run migrate` to create the first super admin.
  SUPER_ADMIN_USER_ID: z.string().min(3).max(100).optional(),
  SUPER_ADMIN_PASSWORD: z.string().min(8, 'SUPER_ADMIN_PASSWORD must be at least 8 characters').optional(),
  SUPER_ADMIN_NAME: z.string().min(1).default('Super Admin'),
  SUPER_ADMIN_EMAIL: z
    .union([z.email(), z.literal('')])
    .optional()
    .transform((v) => v || undefined),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('\n');
  // eslint-disable-next-line no-console
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const env = parsed.data;

const corsOrigins = env.CORS_ORIGINS.split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (env.NODE_ENV === 'production') {
  const problems: string[] = [];
  if (/change_me|your_|example/i.test(env.JWT_SECRET)) problems.push('JWT_SECRET still holds the example value');
  if (corsOrigins.includes('*')) problems.push('CORS_ORIGINS must list explicit origins in production, not "*"');
  if (env.SUPER_ADMIN_PASSWORD && /change_me/i.test(env.SUPER_ADMIN_PASSWORD)) {
    problems.push('SUPER_ADMIN_PASSWORD still holds the example value');
  }
  if (problems.length > 0) {
    // eslint-disable-next-line no-console
    console.error(`Insecure production configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
}

export const config = Object.freeze({
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isDevelopment: env.NODE_ENV === 'development',
  db: Object.freeze({
    host: env.DB_HOST,
    port: env.DB_PORT,
    name: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    dialect: env.DB_DIALECT,
    ssl: env.DB_SSL,
    sslCa: env.DB_SSL_CA || null,
  }),
  jwt: Object.freeze({
    secret: env.JWT_SECRET,
    expiresIn: env.JWT_EXPIRES_IN,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  }),
  security: Object.freeze({
    corsOrigins: Object.freeze(corsOrigins),
    trustProxy: env.TRUST_PROXY,
    rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MINUTES * 60 * 1000,
    rateLimitMax: env.RATE_LIMIT_MAX,
    loginRateLimitMax: env.LOGIN_RATE_LIMIT_MAX,
    bcryptSaltRounds: env.BCRYPT_SALT_ROUNDS,
  }),
  mail: Object.freeze({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
    from: env.MAIL_FROM ?? env.SMTP_USER,
  }),
  upload: Object.freeze({
    dir: path.resolve(process.cwd(), env.UPLOAD_DIR),
    publicBaseUrl: env.PUBLIC_BASE_URL.replace(/\/+$/, ''),
    maxLogoSizeBytes: Math.round(env.MAX_LOGO_SIZE_MB * 1024 * 1024),
    maxStudentFileSizeBytes: Math.round(env.MAX_STUDENT_FILE_SIZE_MB * 1024 * 1024),
    maxBulkFileSizeBytes: Math.round(env.MAX_BULK_FILE_SIZE_MB * 1024 * 1024),
    maxBulkRows: env.MAX_BULK_ROWS,
    maxStudentBulkRows: env.MAX_STUDENT_BULK_ROWS,
    maxStaffBulkRows: env.MAX_STAFF_BULK_ROWS,
    maxStaffPhotoSizeBytes: Math.round(env.MAX_STAFF_PHOTO_SIZE_MB * 1024 * 1024),
    /** Excel templates for the bulk uploads (templates/ at the project root). */
    templatesDir: path.resolve(process.cwd(), 'templates'),
  }),
  log: Object.freeze({
    dir: path.resolve(process.cwd(), env.LOG_DIR),
    retentionDays: env.LOG_RETENTION_DAYS,
    toFile: env.LOG_TO_FILE,
  }),
  superAdmin: Object.freeze({
    userId: env.SUPER_ADMIN_USER_ID,
    password: env.SUPER_ADMIN_PASSWORD,
    name: env.SUPER_ADMIN_NAME,
    email: env.SUPER_ADMIN_EMAIL,
  }),
});

export type AppConfig = typeof config;
