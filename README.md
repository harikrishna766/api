# schoolAPi_Management

Backend for a School Management system:
**Node.js · Express · TypeScript · Sequelize (MySQL / mysql2) · Zod · JWT · Nodemailer · Multer**

API reference: **[docs/API.md](docs/API.md)**

## Quick start

Requires **Node.js 22 or newer** (`.nvmrc` pins 24) and MySQL 8.

```bash
nvm use                   # switches to Node 24
cp .env.example .env      # then fill in DB, SMTP, JWT and super admin values
npm install
npm run migrate           # creates the database and tables, seeds roles and the super admin
npm run dev               # starts the server with nodemon + ts-node
```

Then log in as the super admin (`SUPER_ADMIN_USER_ID` / `SUPER_ADMIN_PASSWORD` from `.env`) with `POST /api/v1/auth/login`, and register schools with `POST /api/v1/schoolRegistration`.

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Runs `src/server.ts` with nodemon + ts-node, restarting on changes |
| `npm run build` | Compiles TypeScript to `dist/` |
| `npm start` | Runs the compiled build (`dist/server.js`) |
| `npm run migrate` | Creates the database, missing tables, roles and the super admin. Never drops or alters anything |
| `npm run typecheck` | Type-checks without emitting files |
| `npm run templates` | Rebuilds the Excel bulk-upload templates in `templates/` from `src/constants/bulk-templates.ts` |

## Environment

All settings come from `.env` and are validated with Zod at startup. The app exits with a clear message if something is missing or invalid. Wrap values containing `#` in double quotes, or dotenv cuts them off at the `#`.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `5000` | |
| `NODE_ENV` | `development` | `development` \| `production` \| `test` (SQL logged only in development) |
| `DB_HOST`, `DB_USER` | required | |
| `DB_PORT` | `3306` | |
| `DB_NAME` | required | Letters, digits, underscore |
| `DB_PASSWORD` | empty | |
| `DB_DIALECT` | required | Must be `mysql` |
| `JWT_SECRET` | required | At least 32 characters |
| `JWT_EXPIRES_IN` | `1h` | e.g. `3600`, `60m`, `1h` |
| `JWT_ISSUER`, `JWT_AUDIENCE` | `school-api-management`, `school-api-clients` | Checked on every token |
| `CORS_ORIGINS` | `*` | Comma-separated browser origins. `*` is refused in production |
| `TRUST_PROXY` | `false` | Number of proxies in front of the app (e.g. `1` behind Nginx), so rate limits see the real IP |
| `RATE_LIMIT_WINDOW_MINUTES` / `RATE_LIMIT_MAX` | `15` / `300` | Requests per IP per window on `/api` |
| `LOGIN_RATE_LIMIT_MAX` | `10` | Failed logins per account per window (per IP: 3×); also change-password attempts |
| `BCRYPT_SALT_ROUNDS` | `12` | Cost for new password hashes (10–15) |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` | required | For Gmail, `SMTP_PASSWORD` must be an [App Password](https://myaccount.google.com/apppasswords), not the account password |
| `SMTP_PORT` / `SMTP_SECURE` | `465` / `false` | Gmail: `465` + `true`, or `587` + `false` |
| `MAIL_FROM` | `SMTP_USER` | e.g. `"School Management <you@gmail.com>"` |
| `UPLOAD_DIR` | `uploads` | Local folder for logos |
| `PUBLIC_BASE_URL` | `http://localhost:5000` | Used to build `logo_url` |
| `MAX_LOGO_SIZE_MB` | `2` | |
| `MAX_STUDENT_FILE_SIZE_MB` | `2` | Student Aadhaar copy / photo |
| `MAX_STAFF_PHOTO_SIZE_MB` | `2` | Staff profile photo (PNG / JPG) |
| `MAX_STAFF_BULK_ROWS` | `200` | Max rows per staff Excel upload |
| `MAX_BULK_FILE_SIZE_MB` | `5` | Excel bulk uploads (departments, teacher roles, subjects) |
| `MAX_BULK_ROWS` | `1000` | Most records per bulk-upload file |
| `LOG_DIR` | `logs` | Folder for the daily log files |
| `LOG_RETENTION_DAYS` | `7` | Log files older than this many days (today included) are deleted automatically |
| `LOG_TO_FILE` | `true` | `false` logs to the console only |
| `SUPER_ADMIN_USER_ID`, `SUPER_ADMIN_PASSWORD` | unset | First super admin, created by `migrate` if missing |
| `SUPER_ADMIN_NAME`, `SUPER_ADMIN_EMAIL` | `Super Admin`, unset | |

## Security

| Area | What is in place | Where |
|---|---|---|
| HTTP headers | Helmet: `Content-Security-Policy: default-src 'none'`, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, HSTS in production, no `X-Powered-By` | `middlewares/security.middleware.ts` |
| CORS | Allow-list from `CORS_ORIGINS`; no cookies / credentials | `middlewares/security.middleware.ts` |
| Rate limiting | All `/api` routes per IP; login per IP and per account (failed attempts only); change-password per user. Returns `429` with `RateLimit` / `Retry-After` headers | `middlewares/security.middleware.ts` |
| Passwords | bcrypt (cost `BCRYPT_SALT_ROUNDS`), strength rules on change, constant-time login whether or not the user exists, forced change of generated passwords | `services/auth.service.ts`, `validators/auth.validator.ts` |
| JWT | HS256 only, secret ≥ 32 chars, `iss` / `aud` / `exp` checked | `services/auth.service.ts`, `middlewares/auth.middleware.ts` |
| Session revocation | Every request re-reads the user: tokens stop working at once after a password change (the `sv` claim is a fingerprint of the password hash) or when the user, role or school is no longer `Active`. Role and school come from the database, not the token | `middlewares/auth.middleware.ts` |
| Authorization | Role checks (`authorize`) and school scoping: users only reach students of their own school | `middlewares/auth.middleware.ts`, `services/student.service.ts` |
| Input validation | Zod on params, query, body, headers and files; 1 MB JSON limit; flat urlencoded parsing; parameterised queries through Sequelize | `middlewares/validate.middleware.ts`, `validators/` |
| File uploads | Size / count limits, real type detected from file bytes (not the client's mimetype), random file names, private student files never served publicly | `middlewares/upload.middleware.ts`, `validators/`, `services/storage.service.ts` |
| Responses | `Cache-Control: no-store` on all API responses; no stack traces or DB details in production; `/health` hides environment and uptime in production | `app.ts`, `middlewares/error.middleware.ts` |
| Traceability | `X-Request-Id` on every response and in error logs; failed logins and rate-limit hits logged (never passwords) | `middlewares/security.middleware.ts`, `utils/logger.ts` |
| Server | Header / request / keep-alive timeouts against slow-client attacks | `server.ts` |
| Config | Startup refuses production with the example `JWT_SECRET` / super-admin password or `CORS_ORIGINS=*` | `config/environment.ts` |

Production checklist (outside this code): run behind HTTPS (TLS at the proxy) and set `TRUST_PROXY`; use a shared rate-limit store (e.g. Redis) when running more than one instance; give the DB user only the privileges it needs; keep `.env` out of git; run `npm audit` regularly.

## Logging

`logger` (in `src/utils/logger.ts`) prints to the console and also writes one file per day to `LOG_DIR`:

- `error-YYYY-MM-DD.log`: `logger.error(...)` lines, with stack traces
- `info-YYYY-MM-DD.log`: `logger.info(...)` and `logger.warn(...)` lines

`logger.debug(...)` (SQL queries in development) goes to the console only. Dates follow the server's local time. Files older than `LOG_RETENTION_DAYS` (7 by default, today included) are deleted at startup and then checked every hour.

## Migration behaviour

`npm run migrate`:

1. Connects to the MySQL server and creates `DB_NAME` if it doesn't exist (utf8mb4).
2. Runs `sequelize.sync()`, which only issues `CREATE TABLE IF NOT EXISTS`, in foreign-key order. It never uses `force` or `alter`, so existing tables and data are untouched.
3. Warns if an existing table lacks columns the model has.
4. Inserts any missing roles: `superAdmin`, `admin`, `principal`, `teacher`, `parent`, `classTeacher`.
5. Creates the super admin from `.env` if that `user_id` doesn't exist.
6. Inserts any missing states, districts and cities from [`data/india-locations.json`](data/README.md) (36 states / UTs, 784 districts, ~7,000 towns). Existing rows are never changed.

Running it again is safe. Changes to existing tables go in hand-applied SQL files under [`migrations/`](migrations/).

## Tables

**`mst_roles`**: `role_id` (PK, auto), `role_name` (unique), `status` (`Active`/`InActive`), `created_on`, `updated_on`

**`mst_schools`**: `school_id` (PK, auto), `school_code` (unique), `school_name`, `logo`, `banner`, `address`, `state_id` / `district_id` / `city_id` (FKs), `pincode`, `school_reg_no`, `banner_text_color`, `banner_background_color`, `school_emailid`, `founder_name`, `founder_phone_no`, `status` (`Active`/`InActive`), `created_on`, `created_by`, `updated_on`, `updated_by`

**`mst_users`**

| Column | Type | Rules |
|---|---|---|
| id | INT | PK, auto increment |
| user_id | VARCHAR(100) | NOT NULL, UNIQUE |
| password | VARCHAR(255) | NOT NULL, bcrypt hash |
| name | VARCHAR(150) | NOT NULL |
| emailid | VARCHAR(255) | NULL, must be a valid email |
| isemailsent | TINYINT(1) | NOT NULL, DEFAULT 0 |
| ischangepassword | TINYINT(1) | NOT NULL, DEFAULT 0. 1 = password has been changed. While 0, the user can only call `/auth/change-password` |
| school_id | INT | NULL (only the super admin has none), FK → mst_schools |
| role_id | INT | NOT NULL, FK → mst_roles |
| status | ENUM('Active','InActive','Hold') | NOT NULL, DEFAULT 'Active' |
| created_on | DATETIME | DEFAULT CURRENT_TIMESTAMP |
| updated_on | DATETIME | DEFAULT CURRENT_TIMESTAMP, set by Sequelize on every update |
| lastlogin | DATETIME | NULL, set on login |

**`mst_states`**: `state_id` (PK, auto), `lgd_code` (unique, LGD state code), `state_name` (unique), `state_type` (`State`/`UT`), `status`, `created_on`, `updated_on`

**`mst_districts`**: `district_id` (PK, auto), `state_id` (FK), `lgd_code` (unique, LGD district code), `district_name`, `status`, `created_on`, `updated_on`

**`mst_citys`**: `city_id` (PK, auto), `state_id` (FK), `district_id` (FK), `city_name` (unique per district), `status`, `created_on`, `updated_on`

**`mst_student`**: `id` (PK, auto), `school_id` (FK), `school_code`, `st_registration_no` (unique), `first_name`, `st_dob`, `gender`, `blood_group`, `father_name`, `mother_name`, `father_phone_no`, `mother_phone_no`, `email_id`, `st_addhar_no`, `father_addhar_no`, `mother_addhar_no`, `nationality`, `religion`, `caste`, `address`, `state_id` / `district_id` / `city_id` (FKs), `pin_code`, `admission_date`, `join_class`, `st_addhar_path`, `st_photo_path`, `status` (`Active`/`Inactive`), `created_by`, `created_on`, `updated_by`, `updated_on`. Unique on (`school_id`, `school_code`, `st_addhar_no`).

**`mst_staff`**: `staff_id` (PK, auto), `school_id` (FK), `employee_no` (unique, `<school_code>SF0001`, also the login user_id), `user_id` (FK → mst_users.id, unique), `first_name`, `last_name`, `gender`, `dob`, `blood_group`, `marital_status`, `phone_no`, `alt_phone_no`, `email_id`, `aadhar_no`, `pan_no`, `qualification`, `experience_years`, `salary`, `department_id` (FK), `teacher_role_id` (FK, designation), `joining_date`, `address`, `state_id` / `district_id` / `city_id` (FKs), `pin_code`, `photo_path`, `class_teacher_class_id` / `class_teacher_section_id` (FKs, classTeacher only), `status` (`Active`/`Inactive`), `created_by`, `created_on`, `updated_by`, `updated_on`. Unique on (`school_id`, `aadhar_no`) and (`school_id`, `email_id`). The staff role (teacher / classTeacher / admin / principal) is the login's `mst_users.role_id`.

**`mst_staff_subject_mappings`**: `mapping_id` (PK, auto), `staff_id` (FK), `school_id` (FK), `class_id` (FK), `section_id` (FK, NULL = every section), `subject_id` (FK), `created_by`, `created_on`. One row per class + section + subject a teacher teaches.

## `POST /api/v1/saveStudentDetails`

Roles: `superAdmin` (any school), or `admin`, `principal`, `classTeacher` (own school only). Body is `multipart/form-data`; every field is mandatory.

- **Headers:** `Authorization: Bearer <token>`, `school_id`, `school_code` (must match each other and the user's school).
- **Fields:** `first_name`, `st_dob` (YYYY-MM-DD, age 2-25), `gender` (Male/Female/Other), `blood_group` (A+ ... O-), `father_name`, `mother_name`, `father_phone_no`, `mother_phone_no` (10-digit mobile), `email_id`, `st_addhar_no`, `father_addhar_no`, `mother_addhar_no` (12 digits with a valid Aadhaar check digit, all three different), `nationality`, `religion`, `caste`, `address`, `state_id`, `district_id`, `city_id` (must belong together), `pin_code`, `admission_date` (not in the future, after `st_dob`), `join_class`.
- **Files:** `st_addhar` (PNG/JPG/PDF) and `st_photo` (PNG/JPG), up to `MAX_STUDENT_FILE_SIZE_MB` each. The type is checked from the file content. Both are stored privately: they are **not** served under `/uploads`.

On success (201):
- `st_registration_no` is `<school_code>ST<0001...>`, numbered per school.
- A parent login is created in `mst_users` with `user_id = st_registration_no`, a generated password and the `parent` role. The login details are emailed to `email_id`. If the email fails, the response includes `temporary_password`.
- Aadhaar numbers come back masked.

A student whose Aadhaar number already exists in the same school is rejected with 409 `Student already exists`.

> Header names contain underscores. nginx drops such headers by default; set `underscores_in_headers on;` if the API runs behind nginx.

## Request validation (Zod)

Payload schemas live in `src/validators/` and are applied with the `validate` middleware. Errors from every part of the request are returned together:

```ts
router.post('/things', validate({ body: createSchema }), asyncHandler(controller.create));
// also: validate({ params, query, headers, file: { field: 'logo', schema: logoFileSchema }, files: { st_photo: schema } })
```

## Structure

```
src/
├── config/          environment.ts (Zod env validation), database.ts (Sequelize + pool)
├── models/          mst-roles, mst-schools, mst-users, index.ts (associations)
├── repositories/    data access per table
├── services/        auth (JWT, bcrypt), school (registration), mail, role, storage (local, S3-ready)
├── controllers/     auth, school
├── routes/          /api/v1/auth (login, change-password), /api/v1/schoolRegistration
├── validators/      Zod schemas (login, school registration, logo file)
├── middlewares/     auth (authenticate / authorize), upload (multer), validate, error, not-found
├── scripts/         migrate.ts, generate-templates.ts
├── utils/           logger, ApiError, asyncHandler, password / digit generators, excel (bulk-upload reader)
├── types/           response types, JWT payload, Express Request augmentation
├── app.ts           Express app factory
└── server.ts        bootstrap and graceful shutdown (SIGINT/SIGTERM)
templates/           Excel templates for bulk uploads (departments, teacher roles, subjects)
uploads/             uploaded logos (git-ignored)
logs/                daily info / error log files (git-ignored)
migrations/          hand-applied SQL for existing databases
docs/API.md          API reference
```
