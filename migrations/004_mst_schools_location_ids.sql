-- Replaces mst_schools.city / state (free text) with state_id, district_id and city_id
-- (foreign keys to mst_states, mst_districts and mst_citys), the same as mst_students.
-- New databases get these columns from `npm run migrate`; run this only if mst_schools already exists:
--   mysql -u <user> -p <database> < migrations/004_mst_schools_location_ids.sql
--
-- Existing rows are matched by name (state_name, then city_name within that state; the district
-- comes from the matched city). If any row can't be matched, step 3 stops with an error and the old
-- city / state columns are left in place: fix those rows by hand
--   UPDATE mst_schools SET state_id = ?, district_id = ?, city_id = ? WHERE school_id = ?;
-- then run steps 3 and 4 again.

-- 1. New columns, nullable while they are filled in.
ALTER TABLE mst_schools
  ADD COLUMN state_id    INT NULL AFTER address,
  ADD COLUMN district_id INT NULL AFTER state_id,
  ADD COLUMN city_id     INT NULL AFTER district_id;

-- 2. Backfill from the old text columns.
UPDATE mst_schools s
  JOIN mst_states st ON st.state_name = TRIM(s.state)
   SET s.state_id = st.state_id;

UPDATE mst_schools s
  JOIN mst_citys c ON c.state_id = s.state_id AND c.city_name = TRIM(s.city)
   SET s.city_id = c.city_id,
       s.district_id = c.district_id;

-- 3. Make them mandatory and add the foreign keys (fails if a row is still unmatched).
ALTER TABLE mst_schools
  MODIFY COLUMN state_id    INT NOT NULL,
  MODIFY COLUMN district_id INT NOT NULL,
  MODIFY COLUMN city_id     INT NOT NULL,
  ADD CONSTRAINT fk_mst_schools_state_id    FOREIGN KEY (state_id)    REFERENCES mst_states (state_id)       ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT fk_mst_schools_district_id FOREIGN KEY (district_id) REFERENCES mst_districts (district_id) ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT fk_mst_schools_city_id     FOREIGN KEY (city_id)     REFERENCES mst_citys (city_id)         ON UPDATE CASCADE ON DELETE RESTRICT;

-- 4. Drop the old text columns.
ALTER TABLE mst_schools
  DROP COLUMN city,
  DROP COLUMN state;
