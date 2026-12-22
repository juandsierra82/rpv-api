-- Baseline (2026-12-20): the schema as it was before migrations, plus what used to be prisma/sql/post-push.sql.
-- Folded in before production use: people.archived_at, users.invite_sent_at, buildings, committees, document types, document archive and delete dates (2026-12-21).

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ResidentType" AS ENUM ('OWNER', 'TENANT', 'OTHER');

-- CreateEnum
CREATE TYPE "TransactionKind" AS ENUM ('CHARGE', 'PAYMENT');

-- CreateEnum
CREATE TYPE "TransactionCategory" AS ENUM ('MAINTENANCE', 'SPECIAL_ASSESSMENT', 'LATE_FEE', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CHECK', 'ACH', 'CARD', 'OTHER');

-- CreateEnum
CREATE TYPE "CommitteeType" AS ENUM ('BOARD', 'DISCIPLINARY', 'BUILDING_MANAGEMENT');

-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('FILE', 'LINK');

-- CreateEnum
CREATE TYPE "DocumentResourceType" AS ENUM ('UNIT', 'PERSON', 'BUILDING', 'COMMITTEE');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('GENERAL', 'MINUTE', 'FINANCIAL', 'LEGAL', 'NOTICE', 'OFFICIAL');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "is_admin" BOOLEAN NOT NULL DEFAULT false,
    "person_id" UUID,
    "invite_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "photo_url" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "buildings" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zip" TEXT NOT NULL,
    "phone" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "buildings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "floor" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_owners" (
    "id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "owner_since" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "unit_owners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_residents" (
    "id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "resident_since" DATE,
    "type" "ResidentType" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "unit_residents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_transactions" (
    "id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "kind" "TransactionKind" NOT NULL,
    "category" "TransactionCategory",
    "amount_cents" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "year" INTEGER NOT NULL,
    "due_date" DATE,
    "description" TEXT,
    "notes" TEXT,
    "person_id" UUID,
    "paid_by" TEXT,
    "method" "PaymentMethod",
    "reference" TEXT,
    "applies_to_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "unit_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sign_in_links" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by_id" UUID,
    "recipient_email" TEXT,
    "note" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "max_uses" INTEGER NOT NULL DEFAULT 1,
    "use_count" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sign_in_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_identities" (
    "id" UUID NOT NULL,
    "sub" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "committees" (
    "id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "type" "CommitteeType" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "max_members" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "committees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "committee_type" "CommitteeType" NOT NULL,
    "max_holders" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "committee_members" (
    "id" UUID NOT NULL,
    "committee_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "start_date" DATE,
    "end_date" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "committee_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "namespace_prefix" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "type" "DocumentType" NOT NULL DEFAULT 'GENERAL',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "url" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "resource_type" "DocumentResourceType",
    "resource_id" UUID,
    "archived_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_sections" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_sections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_person_id_key" ON "users"("person_id");

-- CreateIndex
CREATE INDEX "people_archived_at_idx" ON "people"("archived_at");

-- CreateIndex
CREATE INDEX "buildings_name_idx" ON "buildings"("name");

-- CreateIndex
CREATE INDEX "units_floor_idx" ON "units"("floor");

-- CreateIndex
CREATE UNIQUE INDEX "units_building_id_number_key" ON "units"("building_id", "number");

-- CreateIndex
CREATE INDEX "unit_owners_person_id_idx" ON "unit_owners"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "unit_owners_unit_id_person_id_key" ON "unit_owners"("unit_id", "person_id");

-- CreateIndex
CREATE INDEX "unit_residents_person_id_idx" ON "unit_residents"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "unit_residents_unit_id_person_id_key" ON "unit_residents"("unit_id", "person_id");

-- CreateIndex
CREATE INDEX "unit_transactions_unit_id_date_idx" ON "unit_transactions"("unit_id", "date");

-- CreateIndex
CREATE INDEX "unit_transactions_unit_id_year_idx" ON "unit_transactions"("unit_id", "year");

-- CreateIndex
CREATE INDEX "unit_transactions_year_idx" ON "unit_transactions"("year");

-- CreateIndex
CREATE INDEX "unit_transactions_person_id_idx" ON "unit_transactions"("person_id");

-- CreateIndex
CREATE INDEX "unit_transactions_applies_to_id_idx" ON "unit_transactions"("applies_to_id");

-- CreateIndex
CREATE UNIQUE INDEX "sign_in_links_token_hash_key" ON "sign_in_links"("token_hash");

-- CreateIndex
CREATE INDEX "sign_in_links_created_at_idx" ON "sign_in_links"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_identities_sub_key" ON "user_identities"("sub");

-- CreateIndex
CREATE INDEX "user_identities_user_id_idx" ON "user_identities"("user_id");

-- CreateIndex
CREATE INDEX "committees_type_start_date_idx" ON "committees"("type", "start_date");

-- CreateIndex
CREATE INDEX "committees_name_idx" ON "committees"("name");

-- CreateIndex
CREATE UNIQUE INDEX "committees_building_id_type_start_date_key" ON "committees"("building_id", "type", "start_date");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE INDEX "committee_members_committee_id_end_date_idx" ON "committee_members"("committee_id", "end_date");

-- CreateIndex
CREATE INDEX "committee_members_person_id_idx" ON "committee_members"("person_id");

-- CreateIndex
CREATE INDEX "committee_members_role_id_idx" ON "committee_members"("role_id");

-- CreateIndex
CREATE INDEX "announcements_date_idx" ON "announcements"("date");

-- CreateIndex
CREATE INDEX "documents_namespace_prefix_sort_order_idx" ON "documents"("namespace_prefix", "sort_order");

-- CreateIndex
CREATE INDEX "documents_resource_type_resource_id_type_idx" ON "documents"("resource_type", "resource_id", "type");

-- CreateIndex
CREATE INDEX "document_sections_document_id_sort_order_idx" ON "document_sections"("document_id", "sort_order");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_owners" ADD CONSTRAINT "unit_owners_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_owners" ADD CONSTRAINT "unit_owners_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_residents" ADD CONSTRAINT "unit_residents_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_residents" ADD CONSTRAINT "unit_residents_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_transactions" ADD CONSTRAINT "unit_transactions_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_transactions" ADD CONSTRAINT "unit_transactions_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_transactions" ADD CONSTRAINT "unit_transactions_applies_to_id_fkey" FOREIGN KEY ("applies_to_id") REFERENCES "unit_transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sign_in_links" ADD CONSTRAINT "sign_in_links_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committees" ADD CONSTRAINT "committees_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_committee_id_fkey" FOREIGN KEY ("committee_id") REFERENCES "committees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committee_members" ADD CONSTRAINT "committee_members_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_sections" ADD CONSTRAINT "document_sections_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Generated columns and check constraints (Prisma cannot define these).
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

ALTER TABLE committees DROP CONSTRAINT IF EXISTS committees_dates_check;
ALTER TABLE committees ADD CONSTRAINT committees_dates_check
  CHECK (end_date IS NULL OR end_date >= start_date);

ALTER TABLE committees DROP CONSTRAINT IF EXISTS committees_max_members_check;
ALTER TABLE committees ADD CONSTRAINT committees_max_members_check
  CHECK (max_members IS NULL OR max_members >= 1);

ALTER TABLE committee_members DROP CONSTRAINT IF EXISTS committee_members_dates_check;
ALTER TABLE committee_members ADD CONSTRAINT committee_members_dates_check
  CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date);

ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_code_check;
ALTER TABLE roles ADD CONSTRAINT roles_code_check
  CHECK (code ~ '^[A-Z][A-Z0-9_]*$');

ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_max_holders_check;
ALTER TABLE roles ADD CONSTRAINT roles_max_holders_check
  CHECK (max_holders IS NULL OR max_holders >= 1);
