-- CreateEnum
CREATE TYPE "TransacteeType" AS ENUM ('UNIT', 'PROJECT');

-- CreateEnum
CREATE TYPE "RepeatUnit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('PENDING', 'ACTIVE', 'COMPLETED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VendorCredentialType" AS ENUM ('LICENSE', 'CERTIFICATION', 'INSURANCE', 'OTHER');

-- AlterEnum
ALTER TYPE "DocumentType" ADD VALUE 'INVOICE';

-- AlterEnum
ALTER TYPE "DocumentResourceType" ADD VALUE 'PROJECT';
ALTER TYPE "DocumentResourceType" ADD VALUE 'VENDOR';
ALTER TYPE "DocumentResourceType" ADD VALUE 'TRANSACTION_GROUP';
ALTER TYPE "DocumentResourceType" ADD VALUE 'TRANSACTION';

-- AlterTable
ALTER TABLE "units" ADD COLUMN     "charged_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "paid_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "deactivated_at" TIMESTAMP(3),
ADD COLUMN     "deactivated_by_id" UUID;

-- CreateTable
CREATE TABLE "transaction_groups" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "date" DATE NOT NULL,
    "year" INTEGER GENERATED ALWAYS AS (EXTRACT(YEAR FROM "date")::integer) STORED NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "created_by_id" UUID,
    "sent_to_accountant_at" TIMESTAMP(3),
    "reverses_group_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transaction_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "transactee_type" "TransacteeType" NOT NULL,
    "transactee_id" UUID NOT NULL,
    "kind" "TransactionKind" NOT NULL,
    "category" "TransactionCategory",
    "amount_cents" INTEGER NOT NULL,
    "vendor_id" UUID,
    "funding_directive_id" UUID,
    "due_date" DATE,
    "description" TEXT,
    "notes" TEXT,
    "person_id" UUID,
    "paid_by" TEXT,
    "method" "PaymentMethod",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "funding_directives" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "description" TEXT,
    "unit_charged_cents" INTEGER NOT NULL DEFAULT 0,
    "unit_paid_cents" INTEGER NOT NULL DEFAULT 0,
    "project_charged_cents" INTEGER NOT NULL DEFAULT 0,
    "project_paid_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "funding_directives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_funding" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "funding_directive_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_funding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "projected_start_date" DATE,
    "projected_end_date" DATE,
    "actual_start_date" DATE,
    "actual_end_date" DATE,
    "repeat_start_date" DATE,
    "repeat_every" INTEGER,
    "repeat_unit" "RepeatUnit",
    "repeat_week" INTEGER,
    "charged_cents" INTEGER NOT NULL DEFAULT 0,
    "paid_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflows" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "projected_start_date" DATE,
    "projected_end_date" DATE,
    "actual_start_date" DATE,
    "actual_end_date" DATE,
    "repeat_start_date" DATE,
    "repeat_every" INTEGER,
    "repeat_unit" "RepeatUnit",
    "repeat_week" INTEGER,
    "parent_id" UUID,
    "parent_required" BOOLEAN NOT NULL DEFAULT true,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_steps" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "projected_start_date" DATE,
    "projected_end_date" DATE,
    "actual_start_date" DATE,
    "actual_end_date" DATE,
    "repeat_start_date" DATE,
    "repeat_every" INTEGER,
    "repeat_unit" "RepeatUnit",
    "repeat_week" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "step_parents" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "parent_id" UUID NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "step_parents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendors" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "website" TEXT,
    "street" TEXT,
    "city" TEXT,
    "state" TEXT,
    "zip" TEXT,
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "charged_cents" INTEGER NOT NULL DEFAULT 0,
    "paid_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_credentials" (
    "id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "type" "VendorCredentialType" NOT NULL,
    "name" TEXT NOT NULL,
    "issuer" TEXT,
    "number" TEXT,
    "issued_date" DATE,
    "expires_date" DATE,
    "coverage_cents" BIGINT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_assignments" (
    "id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "workflow_id" UUID,
    "step_id" UUID,
    "role" TEXT NOT NULL,
    "start_date" DATE,
    "end_date" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_matches" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transaction_groups_number_key" ON "transaction_groups"("number");

-- CreateIndex
CREATE UNIQUE INDEX "transaction_groups_reverses_group_id_key" ON "transaction_groups"("reverses_group_id");

-- CreateIndex
CREATE INDEX "transaction_groups_date_idx" ON "transaction_groups"("date");

-- CreateIndex
CREATE INDEX "transaction_groups_year_idx" ON "transaction_groups"("year");

-- CreateIndex
CREATE INDEX "transaction_groups_created_by_id_idx" ON "transaction_groups"("created_by_id");

-- CreateIndex
CREATE INDEX "payment_matches_charge_id_idx" ON "payment_matches"("charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_matches_payment_id_charge_id_key" ON "payment_matches"("payment_id", "charge_id");

-- CreateIndex
CREATE INDEX "transactions_transactee_type_transactee_id_idx" ON "transactions"("transactee_type", "transactee_id");

-- CreateIndex
CREATE INDEX "transactions_group_id_idx" ON "transactions"("group_id");

-- CreateIndex
CREATE INDEX "transactions_vendor_id_idx" ON "transactions"("vendor_id");

-- CreateIndex
CREATE INDEX "transactions_funding_directive_id_idx" ON "transactions"("funding_directive_id");

-- CreateIndex
CREATE INDEX "transactions_person_id_idx" ON "transactions"("person_id");

-- CreateIndex
CREATE INDEX "project_funding_funding_directive_id_idx" ON "project_funding"("funding_directive_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_funding_project_id_funding_directive_id_key" ON "project_funding"("project_id", "funding_directive_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_slug_key" ON "projects"("slug");

-- CreateIndex
CREATE INDEX "projects_building_id_idx" ON "projects"("building_id");

-- CreateIndex
CREATE UNIQUE INDEX "workflows_project_id_id_key" ON "workflows"("project_id", "id");

-- One line of workflows per project: one first workflow (nulls count as equal) and one child each.
-- Checked at commit, so a transaction can rearrange the line. Prisma can't define either option.
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_project_id_parent_id_key"
  UNIQUE NULLS NOT DISTINCT ("project_id", "parent_id") DEFERRABLE INITIALLY DEFERRED;

-- CreateIndex
CREATE UNIQUE INDEX "workflows_project_id_name_key" ON "workflows"("project_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_steps_workflow_id_id_key" ON "workflow_steps"("workflow_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_steps_workflow_id_name_key" ON "workflow_steps"("workflow_id", "name");

-- CreateIndex
CREATE INDEX "step_parents_workflow_id_step_id_idx" ON "step_parents"("workflow_id", "step_id");

-- CreateIndex
CREATE INDEX "step_parents_workflow_id_parent_id_idx" ON "step_parents"("workflow_id", "parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "step_parents_step_id_parent_id_key" ON "step_parents"("step_id", "parent_id");

-- CreateIndex
CREATE INDEX "vendors_name_idx" ON "vendors"("name");

-- CreateIndex
CREATE INDEX "vendors_archived_at_idx" ON "vendors"("archived_at");

-- CreateIndex
CREATE INDEX "vendor_credentials_vendor_id_idx" ON "vendor_credentials"("vendor_id");

-- CreateIndex
CREATE INDEX "vendor_credentials_expires_date_idx" ON "vendor_credentials"("expires_date");

-- CreateIndex
CREATE INDEX "vendor_assignments_vendor_id_idx" ON "vendor_assignments"("vendor_id");

-- CreateIndex
CREATE INDEX "vendor_assignments_project_id_workflow_id_idx" ON "vendor_assignments"("project_id", "workflow_id");

-- CreateIndex
CREATE INDEX "vendor_assignments_workflow_id_step_id_idx" ON "vendor_assignments"("workflow_id", "step_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_deactivated_by_id_fkey" FOREIGN KEY ("deactivated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_groups" ADD CONSTRAINT "transaction_groups_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_groups" ADD CONSTRAINT "transaction_groups_reverses_group_id_fkey" FOREIGN KEY ("reverses_group_id") REFERENCES "transaction_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "transaction_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_funding_directive_id_fkey" FOREIGN KEY ("funding_directive_id") REFERENCES "funding_directives"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_matches" ADD CONSTRAINT "payment_matches_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checked at commit, so a group can be deleted with a charge and the payment matched to it.
-- AddForeignKey
ALTER TABLE "payment_matches" ADD CONSTRAINT "payment_matches_charge_id_fkey" FOREIGN KEY ("charge_id") REFERENCES "transactions"("id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "project_funding" ADD CONSTRAINT "project_funding_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_funding" ADD CONSTRAINT "project_funding_funding_directive_id_fkey" FOREIGN KEY ("funding_directive_id") REFERENCES "funding_directives"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_project_id_parent_id_fkey" FOREIGN KEY ("project_id", "parent_id") REFERENCES "workflows"("project_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "workflow_steps" ADD CONSTRAINT "workflow_steps_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_parents" ADD CONSTRAINT "step_parents_workflow_id_step_id_fkey" FOREIGN KEY ("workflow_id", "step_id") REFERENCES "workflow_steps"("workflow_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "step_parents" ADD CONSTRAINT "step_parents_workflow_id_parent_id_fkey" FOREIGN KEY ("workflow_id", "parent_id") REFERENCES "workflow_steps"("workflow_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_credentials" ADD CONSTRAINT "vendor_credentials_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assignments" ADD CONSTRAINT "vendor_assignments_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assignments" ADD CONSTRAINT "vendor_assignments_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assignments" ADD CONSTRAINT "vendor_assignments_project_id_workflow_id_fkey" FOREIGN KEY ("project_id", "workflow_id") REFERENCES "workflows"("project_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_assignments" ADD CONSTRAINT "vendor_assignments_workflow_id_step_id_fkey" FOREIGN KEY ("workflow_id", "step_id") REFERENCES "workflow_steps"("workflow_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CreateTable
CREATE TABLE "tags" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "taggings" (
    "id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "project_id" UUID,
    "vendor_id" UUID,
    "document_id" UUID,
    "transaction_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "taggings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "taggings_tag_id_idx" ON "taggings"("tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "taggings_project_id_tag_id_key" ON "taggings"("project_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "taggings_vendor_id_tag_id_key" ON "taggings"("vendor_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "taggings_document_id_tag_id_key" ON "taggings"("document_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "taggings_transaction_id_tag_id_key" ON "taggings"("transaction_id", "tag_id");

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CreateEnum
CREATE TYPE "NotableType" AS ENUM ('PROJECT');

-- CreateTable
CREATE TABLE "notes" (
    "id" UUID NOT NULL,
    "notable_type" "NotableType" NOT NULL,
    "notable_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notes_notable_type_notable_id_created_at_idx" ON "notes"("notable_type", "notable_id", "created_at");

-- CreateIndex
CREATE INDEX "notes_user_id_idx" ON "notes"("user_id");

-- AddForeignKey
ALTER TABLE "notes" ADD CONSTRAINT "notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "completions" (
    "id" UUID NOT NULL,
    "project_id" UUID,
    "workflow_id" UUID,
    "step_id" UUID,
    "due_date" DATE NOT NULL,
    "completed_date" DATE NOT NULL,
    "marked_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "completions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "completions_marked_by_id_idx" ON "completions"("marked_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "completions_project_id_due_date_key" ON "completions"("project_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "completions_workflow_id_due_date_key" ON "completions"("workflow_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "completions_step_id_due_date_key" ON "completions"("step_id", "due_date");

-- AddForeignKey
ALTER TABLE "completions" ADD CONSTRAINT "completions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completions" ADD CONSTRAINT "completions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completions" ADD CONSTRAINT "completions_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "workflow_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "completions" ADD CONSTRAINT "completions_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Check constraints and triggers (Prisma cannot define these).
ALTER TABLE projects ADD CONSTRAINT projects_slug_check
  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE projects ADD CONSTRAINT projects_projected_dates_check
  CHECK (projected_start_date IS NULL OR projected_end_date IS NULL OR projected_end_date >= projected_start_date);
ALTER TABLE projects ADD CONSTRAINT projects_actual_dates_check
  CHECK (actual_start_date IS NULL OR actual_end_date IS NULL OR actual_end_date >= actual_start_date);
ALTER TABLE workflows ADD CONSTRAINT workflows_projected_dates_check
  CHECK (projected_start_date IS NULL OR projected_end_date IS NULL OR projected_end_date >= projected_start_date);
ALTER TABLE workflows ADD CONSTRAINT workflows_actual_dates_check
  CHECK (actual_start_date IS NULL OR actual_end_date IS NULL OR actual_end_date >= actual_start_date);
ALTER TABLE workflows ADD CONSTRAINT workflows_parent_check
  CHECK (parent_id <> id);
ALTER TABLE workflow_steps ADD CONSTRAINT workflow_steps_projected_dates_check
  CHECK (projected_start_date IS NULL OR projected_end_date IS NULL OR projected_end_date >= projected_start_date);
ALTER TABLE workflow_steps ADD CONSTRAINT workflow_steps_actual_dates_check
  CHECK (actual_start_date IS NULL OR actual_end_date IS NULL OR actual_end_date >= actual_start_date);
ALTER TABLE step_parents ADD CONSTRAINT step_parents_parent_check
  CHECK (parent_id <> step_id);

-- Tags: names are unique whatever their case, and each tagging belongs to exactly one record.
CREATE UNIQUE INDEX tags_name_key ON tags (lower(name));
ALTER TABLE tags ADD CONSTRAINT tags_name_check CHECK (trim(name) <> '');
ALTER TABLE taggings ADD CONSTRAINT taggings_one_record_check
  CHECK (num_nonnulls(project_id, vendor_id, document_id, transaction_id) = 1);

-- Notes point to their record by type and id: these two triggers do a foreign key's job.
ALTER TABLE notes ADD CONSTRAINT notes_body_check CHECK (trim(body) <> '');

CREATE FUNCTION notes_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.notable_type = 'PROJECT' THEN
    PERFORM 1 FROM projects WHERE id = NEW.notable_id FOR KEY SHARE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no % with id %.', lower(NEW.notable_type::text), NEW.notable_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER notes_check BEFORE INSERT OR UPDATE OF notable_type, notable_id ON notes
  FOR EACH ROW EXECUTE FUNCTION notes_check();

CREATE FUNCTION delete_notes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM notes WHERE notable_type = TG_ARGV[0]::"NotableType" AND notable_id = OLD.id;
  RETURN NULL;
END $$;

CREATE TRIGGER projects_delete_notes AFTER DELETE ON projects
  FOR EACH ROW EXECUTE FUNCTION delete_notes('PROJECT');

-- Repeats: start, every and unit, or none; a week of the month only with months or years. A completion belongs to exactly one project, workflow or step.
ALTER TABLE projects ADD CONSTRAINT projects_repeat_check
  CHECK (num_nonnulls(repeat_start_date, repeat_every, repeat_unit) IN (0, 3) AND repeat_every > 0
    AND (repeat_week IS NULL OR (repeat_week IN (1, 2, 3, 4, -1)
      AND repeat_unit IS NOT NULL AND repeat_unit IN ('MONTH', 'YEAR'))));
ALTER TABLE workflows ADD CONSTRAINT workflows_repeat_check
  CHECK (num_nonnulls(repeat_start_date, repeat_every, repeat_unit) IN (0, 3) AND repeat_every > 0
    AND (repeat_week IS NULL OR (repeat_week IN (1, 2, 3, 4, -1)
      AND repeat_unit IS NOT NULL AND repeat_unit IN ('MONTH', 'YEAR'))));
ALTER TABLE workflow_steps ADD CONSTRAINT workflow_steps_repeat_check
  CHECK (num_nonnulls(repeat_start_date, repeat_every, repeat_unit) IN (0, 3) AND repeat_every > 0
    AND (repeat_week IS NULL OR (repeat_week IN (1, 2, 3, 4, -1)
      AND repeat_unit IS NOT NULL AND repeat_unit IN ('MONTH', 'YEAR'))));
ALTER TABLE completions ADD CONSTRAINT completions_one_record_check
  CHECK (num_nonnulls(project_id, workflow_id, step_id) = 1);

-- No circles. Each trigger locks the project or workflow first, so two simultaneous changes can't
-- each add half of a circle.
CREATE FUNCTION workflows_reject_circle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM projects WHERE id = NEW.project_id FOR NO KEY UPDATE;
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_id
      UNION
      SELECT w.parent_id FROM workflows w JOIN ancestors a ON w.id = a.id
      WHERE w.parent_id IS NOT NULL
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Workflows cannot form a circle.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER workflows_reject_circle
  AFTER INSERT OR UPDATE OF parent_id, id ON workflows
  FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION workflows_reject_circle();

CREATE FUNCTION step_parents_reject_circle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM workflows WHERE id = NEW.workflow_id FOR NO KEY UPDATE;
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_id
      UNION
      SELECT p.parent_id FROM step_parents p JOIN ancestors a ON p.step_id = a.id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.step_id
  ) THEN
    RAISE EXCEPTION 'Workflow steps cannot form a circle.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER step_parents_reject_circle
  AFTER INSERT OR UPDATE ON step_parents
  FOR EACH ROW EXECUTE FUNCTION step_parents_reject_circle();

-- One starting step (no parents) per workflow. Checked at commit, so a transaction can rearrange steps.
CREATE FUNCTION workflow_steps_one_start() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  checked_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN checked_id := OLD.workflow_id; ELSE checked_id := NEW.workflow_id; END IF;
  PERFORM 1 FROM workflows WHERE id = checked_id FOR NO KEY UPDATE;
  IF (
    SELECT count(*) FROM workflow_steps s
    WHERE s.workflow_id = checked_id
      AND NOT EXISTS (SELECT 1 FROM step_parents p WHERE p.step_id = s.id)
  ) > 1 THEN
    RAISE EXCEPTION 'A workflow can have only one starting step.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER workflow_steps_one_start
  AFTER INSERT OR UPDATE OF workflow_id ON workflow_steps
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workflow_steps_one_start();

CREATE CONSTRAINT TRIGGER step_parents_one_start
  AFTER UPDATE OR DELETE ON step_parents
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION workflow_steps_one_start();

-- ---------------------------------------------------------------------------------------------
-- Vendors, funding and dates
ALTER TABLE vendor_credentials ADD CONSTRAINT vendor_credentials_dates_check
  CHECK (issued_date IS NULL OR expires_date IS NULL OR expires_date >= issued_date);
ALTER TABLE vendor_credentials ADD CONSTRAINT vendor_credentials_coverage_check
  CHECK (coverage_cents >= 0);
ALTER TABLE vendor_assignments ADD CONSTRAINT vendor_assignments_step_check
  CHECK (step_id IS NULL OR workflow_id IS NOT NULL);
ALTER TABLE vendor_assignments ADD CONSTRAINT vendor_assignments_dates_check
  CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date);
ALTER TABLE funding_directives ADD CONSTRAINT funding_directives_amount_check
  CHECK (amount_cents > 0);

-- ---------------------------------------------------------------------------------------------
-- The ledger
ALTER TABLE transactions ADD CONSTRAINT transactions_amount_check
  CHECK (amount_cents <> 0);
ALTER TABLE transactions ADD CONSTRAINT transactions_vendor_check
  CHECK (transactee_type = 'PROJECT' OR vendor_id IS NULL);
ALTER TABLE transactions ADD CONSTRAINT transactions_description_check
  CHECK (kind = 'PAYMENT' OR COALESCE(trim(description), '') <> '');
ALTER TABLE transaction_groups ADD CONSTRAINT transaction_groups_reverses_check
  CHECK (reverses_group_id <> id);

-- A sent group is locked. Only the link to a deleted user may still be cleared.
-- `year` is left out of the comparison: generated columns are null in a BEFORE trigger.
CREATE FUNCTION transaction_groups_protect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.sent_to_accountant_at IS NOT NULL THEN
    IF TG_OP = 'DELETE'
      OR (to_jsonb(NEW) - '{created_by_id,updated_at,year}'::text[])
        <> (to_jsonb(OLD) - '{created_by_id,updated_at,year}'::text[])
      OR (NEW.created_by_id IS NOT NULL AND NEW.created_by_id IS DISTINCT FROM OLD.created_by_id)
    THEN
      RAISE EXCEPTION 'Transaction group % was sent to the accountant and cannot change.', OLD.number
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.reverses_group_id IS DISTINCT FROM OLD.reverses_group_id THEN
    RAISE EXCEPTION 'A group cannot start or stop being a reversal.' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.reverses_group_id IS NOT NULL THEN
    PERFORM 1 FROM transaction_groups
      WHERE id = NEW.reverses_group_id AND reverses_group_id IS NOT NULL;
    IF FOUND THEN
      RAISE EXCEPTION 'A reversal cannot be reversed.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER transaction_groups_protect
  BEFORE INSERT OR UPDATE OR DELETE ON transaction_groups
  FOR EACH ROW EXECUTE FUNCTION transaction_groups_protect();

-- Raises when a group's transactions can't change: it was sent, or a reversal copies them.
-- The group is locked so it can't be sent or reversed meanwhile. A deleted group isn't found, so
-- its transactions can go with it.
CREATE FUNCTION assert_group_open(checked_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  sent timestamp;
BEGIN
  SELECT sent_to_accountant_at INTO sent FROM transaction_groups WHERE id = checked_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF sent IS NOT NULL THEN
    RAISE EXCEPTION 'The transaction group was sent to the accountant and cannot change.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM transaction_groups WHERE reverses_group_id = checked_id) THEN
    RAISE EXCEPTION 'The transaction group was reversed and cannot change.'
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE FUNCTION transactions_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_reversal boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.person_id IS NULL
    AND (to_jsonb(NEW) - '{person_id,updated_at}'::text[]) = (to_jsonb(OLD) - '{person_id,updated_at}'::text[])
  THEN
    RETURN NEW; -- The person was deleted; allowed even in a sent group.
  END IF;

  IF TG_OP <> 'INSERT' THEN PERFORM assert_group_open(OLD.group_id); END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'INSERT' OR NEW.group_id <> OLD.group_id THEN PERFORM assert_group_open(NEW.group_id); END IF;

  SELECT reverses_group_id IS NOT NULL INTO is_reversal FROM transaction_groups WHERE id = NEW.group_id;
  IF (NEW.amount_cents < 0) <> COALESCE(is_reversal, false) THEN
    RAISE EXCEPTION 'Amounts are negative in a reversing group and positive everywhere else.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- What a foreign key would do; the lock keeps the row from being deleted meanwhile.
  IF NEW.transactee_type = 'UNIT' THEN
    PERFORM 1 FROM units WHERE id = NEW.transactee_id FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM projects WHERE id = NEW.transactee_id FOR NO KEY UPDATE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no % with id %.', lower(NEW.transactee_type::text), NEW.transactee_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF TG_OP = 'UPDATE'
    AND EXISTS (SELECT 1 FROM payment_matches WHERE OLD.id IN (payment_id, charge_id))
    AND ((NEW.kind, NEW.transactee_type, NEW.transactee_id) <> (OLD.kind, OLD.transactee_type, OLD.transactee_id)
      OR NEW.amount_cents < (SELECT sum(amount_cents) FROM payment_matches WHERE OLD.id IN (payment_id, charge_id)))
  THEN
    RAISE EXCEPTION 'A matched charge or payment cannot become something else, or less than what is matched.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER transactions_check
  BEFORE INSERT OR UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION transactions_check();

-- Which charge a payment covers, and how much of it. Kept apart from the transactions so it can still
-- change once their groups were sent to the accountant. What isn't matched is credit.
ALTER TABLE payment_matches ADD CONSTRAINT payment_matches_amount_check
  CHECK (amount_cents > 0);

CREATE FUNCTION payment_matches_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  payment transactions%ROWTYPE;
  charge transactions%ROWTYPE;
BEGIN
  -- Locked so neither group is reversed, and neither side matched twice, at the same moment.
  PERFORM 1 FROM transaction_groups WHERE id IN (
    SELECT group_id FROM transactions WHERE id IN (NEW.payment_id, NEW.charge_id)
  ) ORDER BY id FOR SHARE;
  PERFORM 1 FROM transactions WHERE id IN (NEW.payment_id, NEW.charge_id) ORDER BY id FOR NO KEY UPDATE;
  SELECT * INTO payment FROM transactions WHERE id = NEW.payment_id;
  SELECT * INTO charge FROM transactions WHERE id = NEW.charge_id;
  IF payment.id IS NULL OR charge.id IS NULL THEN RETURN NEW; END IF; -- The foreign keys refuse it.

  IF payment.kind <> 'PAYMENT' OR charge.kind <> 'CHARGE' OR payment.amount_cents < 0 OR charge.amount_cents < 0
    OR (payment.transactee_type, payment.transactee_id) <> (charge.transactee_type, charge.transactee_id)
    OR EXISTS (SELECT 1 FROM transaction_groups WHERE reverses_group_id IN (payment.group_id, charge.group_id))
  THEN
    RAISE EXCEPTION 'A payment can only be matched to a charge of the same unit or project, and neither can be reversed.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount_cents + (
    SELECT COALESCE(sum(amount_cents), 0) FROM payment_matches WHERE payment_id = NEW.payment_id AND id <> NEW.id
  ) > payment.amount_cents THEN
    RAISE EXCEPTION 'A payment cannot be matched for more than its amount.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.amount_cents + (
    SELECT COALESCE(sum(amount_cents), 0) FROM payment_matches WHERE charge_id = NEW.charge_id AND id <> NEW.id
  ) > charge.amount_cents THEN
    RAISE EXCEPTION 'A charge cannot be matched for more than its amount.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER payment_matches_check
  BEFORE INSERT OR UPDATE ON payment_matches
  FOR EACH ROW EXECUTE FUNCTION payment_matches_check();

-- A reversed charge no longer needs paying and a reversed payment pays nothing, so their matches go.
CREATE FUNCTION transaction_groups_unmatch_reversed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM transaction_groups WHERE id = NEW.reverses_group_id FOR UPDATE;
  DELETE FROM payment_matches m USING transactions t
    WHERE t.group_id = NEW.reverses_group_id AND t.id IN (m.payment_id, m.charge_id);
  RETURN NULL;
END $$;

CREATE TRIGGER transaction_groups_unmatch_reversed
  AFTER INSERT ON transaction_groups
  FOR EACH ROW WHEN (NEW.reverses_group_id IS NOT NULL)
  EXECUTE FUNCTION transaction_groups_unmatch_reversed();

-- Stored totals: adds one transaction (sign 1) or takes it back (sign -1).
CREATE FUNCTION add_to_totals(entry transactions, sign integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  charged integer := CASE WHEN entry.kind = 'CHARGE' THEN sign * entry.amount_cents ELSE 0 END;
  paid integer := CASE WHEN entry.kind = 'PAYMENT' THEN sign * entry.amount_cents ELSE 0 END;
BEGIN
  IF entry.transactee_type = 'UNIT' THEN
    UPDATE units SET charged_cents = charged_cents + charged, paid_cents = paid_cents + paid
      WHERE id = entry.transactee_id;
    UPDATE funding_directives
      SET unit_charged_cents = unit_charged_cents + charged, unit_paid_cents = unit_paid_cents + paid
      WHERE id = entry.funding_directive_id;
  ELSE
    UPDATE projects SET charged_cents = charged_cents + charged, paid_cents = paid_cents + paid
      WHERE id = entry.transactee_id;
    UPDATE vendors SET charged_cents = charged_cents + charged, paid_cents = paid_cents + paid
      WHERE id = entry.vendor_id;
    UPDATE funding_directives
      SET project_charged_cents = project_charged_cents + charged, project_paid_cents = project_paid_cents + paid
      WHERE id = entry.funding_directive_id;
  END IF;
END $$;

CREATE FUNCTION transactions_update_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM add_to_totals(OLD, -1); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM add_to_totals(NEW, 1); END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER transactions_update_totals
  AFTER INSERT OR DELETE OR UPDATE OF
    transactee_type, transactee_id, kind, amount_cents, vendor_id, funding_directive_id
  ON transactions
  FOR EACH ROW EXECUTE FUNCTION transactions_update_totals();

-- The other half of the foreign key: units and projects with transactions stay.
CREATE FUNCTION transactee_protect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'DELETE' OR NEW.id <> OLD.id) AND EXISTS (
    SELECT 1 FROM transactions
    WHERE transactee_type = TG_ARGV[0]::"TransacteeType" AND transactee_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'This % has transactions.', lower(TG_ARGV[0]) USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER units_with_transactions BEFORE DELETE OR UPDATE OF id ON units
  FOR EACH ROW EXECUTE FUNCTION transactee_protect('UNIT');
CREATE TRIGGER projects_with_transactions BEFORE DELETE OR UPDATE OF id ON projects
  FOR EACH ROW EXECUTE FUNCTION transactee_protect('PROJECT');

-- ---------------------------------------------------------------------------------------------
-- Move the old ledger over: each entry gets its own group (with the same id), and the triggers
-- above fill in the units' totals. A charge without a description gets "Charge".
INSERT INTO transaction_groups (id, date, description, reference, created_at, updated_at)
  SELECT id, date, COALESCE(NULLIF(trim(description), ''), initcap(kind::text)), reference, created_at, updated_at
  FROM unit_transactions ORDER BY date, created_at;
INSERT INTO transactions (id, group_id, transactee_type, transactee_id, kind, category, amount_cents,
    due_date, description, notes, person_id, paid_by, method, created_at, updated_at)
  SELECT id, id, 'UNIT', unit_id, kind, category, amount_cents, due_date,
    CASE WHEN kind = 'CHARGE' THEN COALESCE(NULLIF(trim(description), ''), 'Charge') ELSE description END, notes, person_id, paid_by, method, created_at, updated_at
  FROM unit_transactions ORDER BY kind, date, created_at;
-- Each payment is matched to its charge, up to what was still owed on it.
INSERT INTO payment_matches (id, payment_id, charge_id, amount_cents, created_at, updated_at)
  SELECT gen_random_uuid(), id, applies_to_id, LEAST(amount_cents, owed), created_at, updated_at
  FROM (
    SELECT p.*, c.amount_cents - COALESCE(sum(p.amount_cents) OVER (
      PARTITION BY c.id ORDER BY p.date, p.created_at, p.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS owed
    FROM unit_transactions p JOIN unit_transactions c ON c.id = p.applies_to_id AND c.kind = 'CHARGE'
    WHERE p.kind = 'PAYMENT'
  ) payments WHERE owed > 0;
DROP TABLE unit_transactions;
