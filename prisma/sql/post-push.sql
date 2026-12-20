-- What Prisma can't define itself: generated columns and check constraints.
-- Runs after every `prisma db push` (yarn db:push / db:reset). Safe to run repeatedly.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'unit_transactions'
      AND column_name = 'year' AND is_generated = 'ALWAYS'
  ) THEN
    ALTER TABLE unit_transactions DROP COLUMN IF EXISTS year;
    ALTER TABLE unit_transactions
      ADD COLUMN year integer GENERATED ALWAYS AS (EXTRACT(YEAR FROM date)::integer) STORED NOT NULL;
    CREATE INDEX unit_transactions_unit_id_year_idx ON unit_transactions (unit_id, year);
    CREATE INDEX unit_transactions_year_idx ON unit_transactions (year);
  END IF;
END $$;

ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_resource_check;
ALTER TABLE documents ADD CONSTRAINT documents_resource_check
  CHECK ((resource_type IS NULL) = (resource_id IS NULL));

ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_namespace_prefix_check;
ALTER TABLE documents ADD CONSTRAINT documents_namespace_prefix_check
  CHECK (namespace_prefix ~ '^[a-z0-9]+(-[a-z0-9]+)*(/[a-z0-9]+(-[a-z0-9]+)*)*$');
