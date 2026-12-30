-- Private guardian details transcribed from enrollment archives.
-- Legacy students.parent_name/phone remain the application's existing
-- roster fields; this table is available only to parish managers
-- and privileged import jobs.
BEGIN;

CREATE TABLE public.student_guardian_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  guardian_name text NOT NULL CHECK (length(btrim(guardian_name)) BETWEEN 1 AND 200),
  phone text CHECK (phone IS NULL OR length(btrim(phone)) BETWEEN 3 AND 40),
  email text CHECK (
    email IS NULL OR (
      length(btrim(email)) BETWEEN 3 AND 320 AND
      btrim(email) ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    )
  ),
  address text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX student_guardian_contacts_student_name_idx
  ON public.student_guardian_contacts(student_id, lower(btrim(guardian_name)));

ALTER TABLE public.student_guardian_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.student_guardian_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.student_guardian_contacts TO authenticated;
GRANT ALL PRIVILEGES ON TABLE public.student_guardian_contacts TO service_role;

CREATE POLICY student_guardian_contacts_manager_read
  ON public.student_guardian_contacts
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.students s
      WHERE s.id = student_guardian_contacts.student_id
        AND public.can_manage_parish(s.paroquia_id)
    )
  );

COMMENT ON TABLE public.student_guardian_contacts IS
  'Private archive-derived guardian contact details. Authenticated reads are restricted to admins and coordinators for the student parish; writes are reserved for privileged import jobs.';
COMMENT ON COLUMN public.student_guardian_contacts.student_id IS
  'Canonical student FK. Multiple guardian contact rows are allowed per student.';

COMMIT;
