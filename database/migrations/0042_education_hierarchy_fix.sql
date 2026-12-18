-- 0042: corrects 0040. The early return let a structural update skip validation when a parent was set to NULL while a child stayed set.
-- Never edit 0040 (deployed); this replaces the function body only. The trigger itself is unchanged.
CREATE OR REPLACE FUNCTION wcim_education_hierarchy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f record; p record;
BEGIN
  -- A referential action (ON DELETE SET NULL on a directory entry) must never be blocked: it runs inside the system trigger, so the depth is above 1.
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  -- ANY change to ANY structural column validates the WHOLE resulting record (clearing a parent while a child stays set is a change too).
  -- Updates that touch no structural column leave legacy incomplete records alone.
  IF TG_OP = 'UPDATE'
     AND NEW.institution_id IS NOT DISTINCT FROM OLD.institution_id AND NEW.campus_id IS NOT DISTINCT FROM OLD.campus_id AND NEW.faculty_id IS NOT DISTINCT FROM OLD.faculty_id
     AND NEW.department_id IS NOT DISTINCT FROM OLD.department_id AND NEW.programme_id IS NOT DISTINCT FROM OLD.programme_id THEN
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
