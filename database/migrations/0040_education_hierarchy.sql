-- 0040: an education record's campus / faculty / department / programme must form a real chain inside ONE institution, enforced by the database too.
-- Checked on INSERT and whenever a structural column is set to a different non-null value. Legacy rows are never re-validated or touched, and
-- ON DELETE SET NULL (which only ever sets a column to null) is not blocked. Inactive directory entries cannot be newly chosen.
CREATE OR REPLACE FUNCTION wcim_education_hierarchy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f record; p record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.institution_id IS NOT DISTINCT FROM OLD.institution_id
     AND (NEW.campus_id IS NULL OR NEW.campus_id IS NOT DISTINCT FROM OLD.campus_id)
     AND (NEW.faculty_id IS NULL OR NEW.faculty_id IS NOT DISTINCT FROM OLD.faculty_id)
     AND (NEW.department_id IS NULL OR NEW.department_id IS NOT DISTINCT FROM OLD.department_id)
     AND (NEW.programme_id IS NULL OR NEW.programme_id IS NOT DISTINCT FROM OLD.programme_id) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM institutions WHERE id = NEW.institution_id AND status = 'approved' AND active) THEN
    RAISE EXCEPTION 'education: the institution is not available' USING ERRCODE = '23514';
  END IF;
  IF NEW.campus_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM institution_campuses WHERE id = NEW.campus_id AND institution_id = NEW.institution_id AND active) THEN
    RAISE EXCEPTION 'education: the campus does not belong to this institution or is inactive' USING ERRCODE = '23514';
  END IF;
  IF NEW.faculty_id IS NOT NULL THEN
    SELECT * INTO f FROM institution_faculties WHERE id = NEW.faculty_id AND institution_id = NEW.institution_id AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'education: the faculty does not belong to this institution or is inactive' USING ERRCODE = '23514'; END IF;
    IF NEW.campus_id IS NOT NULL AND f.campus_id IS NOT NULL AND f.campus_id <> NEW.campus_id THEN
      RAISE EXCEPTION 'education: the faculty is not on the selected campus' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.department_id IS NOT NULL AND (NEW.faculty_id IS NULL OR NOT EXISTS (SELECT 1 FROM institution_departments WHERE id = NEW.department_id AND faculty_id = NEW.faculty_id AND active)) THEN
    RAISE EXCEPTION 'education: the department does not belong to the selected faculty or is inactive' USING ERRCODE = '23514';
  END IF;
  IF NEW.programme_id IS NOT NULL THEN
    IF NEW.faculty_id IS NULL THEN RAISE EXCEPTION 'education: a programme needs its faculty' USING ERRCODE = '23514'; END IF;
    SELECT * INTO p FROM institution_programmes WHERE id = NEW.programme_id AND faculty_id = NEW.faculty_id AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'education: the programme does not belong to the selected faculty or is inactive' USING ERRCODE = '23514'; END IF;
    IF p.department_id IS NOT NULL AND NEW.department_id IS DISTINCT FROM p.department_id THEN
      RAISE EXCEPTION 'education: the programme belongs to a department that was not selected' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS education_hierarchy ON education_records;
CREATE TRIGGER education_hierarchy BEFORE INSERT OR UPDATE ON education_records FOR EACH ROW EXECUTE FUNCTION wcim_education_hierarchy();
