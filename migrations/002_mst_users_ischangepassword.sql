-- Adds mst_users.ischangepassword (1 = user has changed their password; 0 = still on the
-- generated password, so only /auth/change-password is allowed).
-- `npm run migrate` never alters existing tables, so apply this once by hand on databases
-- whose mst_users table was created before this column existed:
--   mysql -u <user> -p <database> < migrations/002_mst_users_ischangepassword.sql

ALTER TABLE mst_users
  ADD COLUMN ischangepassword TINYINT(1) NOT NULL DEFAULT 0 AFTER isemailsent;

-- Existing super admins chose their own password (via .env), so treat it as already changed.
UPDATE mst_users u
  JOIN mst_roles r ON r.role_id = u.role_id
   SET u.ischangepassword = 1
 WHERE r.role_name = 'superAdmin';
