-- Shop Agent learning: conversation outcome fields and the learning tables (additive only)
-- AlterTable
ALTER TABLE "AiTurn" ADD COLUMN     "corrected" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "draftId" INTEGER,
ADD COLUMN     "outcome" TEXT,
ADD COLUMN     "seq" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "AiCommand" (
    "id" SERIAL NOT NULL,
    "pattern" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'learned',
    "suggestionId" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "createdById" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "AiCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiLearnPattern" (
    "id" SERIAL NOT NULL,
    "pattern" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "viaAi" INTEGER NOT NULL DEFAULT 0,
    "viaRules" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "corrected" INTEGER NOT NULL DEFAULT 0,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "examples" JSONB NOT NULL DEFAULT '[]',
    "paramKeys" JSONB NOT NULL DEFAULT '[]',
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "lastRunId" INTEGER,

    CONSTRAINT "AiLearnPattern_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiSuggestion" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "examples" JSONB NOT NULL DEFAULT '[]',
    "count" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "benefit" TEXT NOT NULL,
    "validation" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "firstRunId" INTEGER NOT NULL,
    "lastRunId" INTEGER NOT NULL,
    "decidedById" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "commandId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiLearnRun" (
    "id" SERIAL NOT NULL,
    "cycleKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "lock" TEXT,
    "startedById" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "fromTurnId" INTEGER NOT NULL DEFAULT 0,
    "toTurnId" INTEGER NOT NULL DEFAULT 0,
    "analysed" INTEGER NOT NULL DEFAULT 0,
    "conversations" INTEGER NOT NULL DEFAULT 0,
    "patternsNew" INTEGER NOT NULL DEFAULT 0,
    "patternsUpdated" INTEGER NOT NULL DEFAULT 0,
    "suggestionsNew" INTEGER NOT NULL DEFAULT 0,
    "autoApproved" INTEGER NOT NULL DEFAULT 0,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "nextEligibleAt" TIMESTAMP(3),

    CONSTRAINT "AiLearnRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiCommand_pattern_active_idx" ON "AiCommand"("pattern", "active");

-- CreateIndex
CREATE INDEX "AiLearnPattern_total_idx" ON "AiLearnPattern"("total");

-- CreateIndex
CREATE UNIQUE INDEX "AiLearnPattern_pattern_op_key" ON "AiLearnPattern"("pattern", "op");

-- CreateIndex
CREATE INDEX "AiSuggestion_status_idx" ON "AiSuggestion"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AiSuggestion_kind_pattern_op_key" ON "AiSuggestion"("kind", "pattern", "op");

-- CreateIndex
CREATE UNIQUE INDEX "AiLearnRun_lock_key" ON "AiLearnRun"("lock");

-- CreateIndex
CREATE INDEX "AiLearnRun_status_finishedAt_idx" ON "AiLearnRun"("status", "finishedAt");

-- CreateIndex
CREATE INDEX "AiLearnRun_cycleKey_idx" ON "AiLearnRun"("cycleKey");

