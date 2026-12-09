-- Built projects show their spend as Expenses (December plan, decision 8).
--
-- The 8 Dec meeting: amounts already built and paid off are expenses, not budget; budget
-- is for future work. Finance or a Founder marks a project as already built, and it then
-- has no budget and drops out of budget-used figures. Additive only: one column with a
-- default, so every existing project keeps reading as it does today until someone sets it.

-- AlterTable
ALTER TABLE "projects" ADD COLUMN "alreadyBuilt" BOOLEAN NOT NULL DEFAULT false;
