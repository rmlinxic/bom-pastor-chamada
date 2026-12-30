-- A family contact can be documented without attributing it to a named guardian.
BEGIN;

ALTER TABLE public.student_guardian_contacts
  ALTER COLUMN guardian_name DROP NOT NULL,
  ADD CONSTRAINT student_guardian_contacts_has_detail CHECK (
    guardian_name IS NOT NULL OR phone IS NOT NULL OR email IS NOT NULL OR address IS NOT NULL
  );

CREATE UNIQUE INDEX student_guardian_contacts_one_family_contact_idx
  ON public.student_guardian_contacts(student_id)
  WHERE guardian_name IS NULL;

COMMENT ON COLUMN public.student_guardian_contacts.guardian_name IS
  'NULL when the source identifies a family contact but does not identify the individual responsible.';

COMMIT;
