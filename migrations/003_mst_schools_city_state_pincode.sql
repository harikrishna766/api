-- Adds city, state and pincode to an existing mst_schools table (all mandatory).
-- New databases get these columns from `npm run migrate`; run this only if mst_schools already exists.
-- Existing rows get '' and should be updated with real values afterwards.

ALTER TABLE mst_schools
  ADD COLUMN city    VARCHAR(100) NOT NULL DEFAULT '' AFTER address,
  ADD COLUMN state   VARCHAR(100) NOT NULL DEFAULT '' AFTER city,
  ADD COLUMN pincode VARCHAR(10)  NOT NULL DEFAULT '' AFTER state;

-- Drop the temporary defaults so the app must always supply values.
ALTER TABLE mst_schools
  ALTER COLUMN city DROP DEFAULT,
  ALTER COLUMN state DROP DEFAULT,
  ALTER COLUMN pincode DROP DEFAULT;
