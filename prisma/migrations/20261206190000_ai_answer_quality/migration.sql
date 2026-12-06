-- Shop Agent: answer quality on messages and a bad-answer count on learned phrases (additive only)
-- AlterTable
ALTER TABLE "AiCommand" ADD COLUMN     "bad" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AiTurn" ADD COLUMN     "quality" TEXT,
ADD COLUMN     "qualityWhy" TEXT;

