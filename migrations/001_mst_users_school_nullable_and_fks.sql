-- Needed only for databases where mst_users was created before mst_roles / mst_schools existed.
-- `npm run migrate` never alters existing tables, so apply this once by hand:
--   mysql -u <user> -p <database> < migrations/001_mst_users_school_nullable_and_fks.sql
-- Existing rows must have a valid school_id / role_id, or the foreign keys will fail.

ALTER TABLE mst_users
  MODIFY school_id INT NULL DEFAULT NULL,
  ADD CONSTRAINT fk_mst_users_school_id FOREIGN KEY (school_id)
    REFERENCES mst_schools (school_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT fk_mst_users_role_id FOREIGN KEY (role_id)
    REFERENCES mst_roles (role_id) ON UPDATE CASCADE ON DELETE RESTRICT;
