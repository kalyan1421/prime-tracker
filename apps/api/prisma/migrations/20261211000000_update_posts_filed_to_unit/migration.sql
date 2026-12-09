-- December plan, phase 4: "File on unit" for Updates posts.
-- A finished conversation can leave the board and live on its unit's timeline.
-- Both columns are null for every existing post, so nothing moves off the board.

-- AlterTable
ALTER TABLE "update_board_posts" ADD COLUMN     "filedToUnitAt" TIMESTAMP(3),
ADD COLUMN     "filedToUnitById" TEXT;

-- CreateIndex
CREATE INDEX "update_board_posts_unitId_filedToUnitAt_idx" ON "update_board_posts"("unitId", "filedToUnitAt");

-- AddForeignKey
ALTER TABLE "update_board_posts" ADD CONSTRAINT "update_board_posts_filedToUnitById_fkey" FOREIGN KEY ("filedToUnitById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

