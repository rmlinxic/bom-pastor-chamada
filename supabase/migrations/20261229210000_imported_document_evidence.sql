-- Document evidence from a verified local scan doesn't impersonate a staff reviewer.
BEGIN;

ALTER TABLE public.rematricula_document_inventory
  ALTER COLUMN updated_by DROP NOT NULL,
  ADD COLUMN scan_sha256 text,
  ADD COLUMN scan_page integer,
  ADD CONSTRAINT rematricula_inventory_verification_source CHECK (
    (scan_sha256 IS NULL AND scan_page IS NULL AND updated_by IS NOT NULL)
    OR (
      scan_sha256 IS NOT NULL
      AND scan_sha256 ~ '^[0-9a-f]{64}$'
      AND scan_page IS NOT NULL
      AND scan_page > 0
      AND (updated_by IS NOT NULL OR status = 'verified')
    )
  );

COMMENT ON COLUMN public.rematricula_document_inventory.scan_sha256 IS
  'Checksum of an independently matched archive scan. The scan itself remains outside the database.';

COMMIT;
