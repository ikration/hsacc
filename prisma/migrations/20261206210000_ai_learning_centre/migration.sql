-- CreateTable
CREATE TABLE "AiQuerySuggestion" (
    "id" SERIAL NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "modules" TEXT[],
    "spec" JSONB NOT NULL,
    "phrases" TEXT[],
    "confidence" INTEGER NOT NULL DEFAULT 50,
    "source" TEXT NOT NULL DEFAULT 'data',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "sample" JSONB,
    "sampleAt" TIMESTAMP(3),
    "queryId" INTEGER,
    "decidedById" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiQuerySuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiQuery" (
    "id" SERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "modules" TEXT[],
    "spec" JSONB NOT NULL,
    "phrases" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "suggestionId" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "lastRunAt" TIMESTAMP(3),
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiQuery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiQueryLog" (
    "id" SERIAL NOT NULL,
    "queryId" INTEGER,
    "suggestionId" INTEGER,
    "userId" INTEGER,
    "kind" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "ms" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiQueryLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiKnowledge" (
    "id" SERIAL NOT NULL,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "source" TEXT NOT NULL DEFAULT 'owner',
    "turnId" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "AiKnowledge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiQuerySuggestion_dedupeKey_key" ON "AiQuerySuggestion"("dedupeKey");

-- CreateIndex
CREATE INDEX "AiQuerySuggestion_status_confidence_idx" ON "AiQuerySuggestion"("status", "confidence");

-- CreateIndex
CREATE UNIQUE INDEX "AiQuery_key_key" ON "AiQuery"("key");

-- CreateIndex
CREATE INDEX "AiQuery_active_idx" ON "AiQuery"("active");

-- CreateIndex
CREATE INDEX "AiQueryLog_queryId_at_idx" ON "AiQueryLog"("queryId", "at");

-- CreateIndex
CREATE INDEX "AiQueryLog_at_idx" ON "AiQueryLog"("at");

-- CreateIndex
CREATE INDEX "AiKnowledge_status_idx" ON "AiKnowledge"("status");

