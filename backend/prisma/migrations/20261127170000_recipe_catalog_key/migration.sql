-- AlterTable
ALTER TABLE "Recipe" ADD COLUMN     "catalogKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Recipe_householdId_catalogKey_key" ON "Recipe"("householdId", "catalogKey");
