-- AI assistant: its history and the entries it prepared. Additive only; no existing table changes.
CREATE TABLE "AiTurn" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "conversationId" TEXT NOT NULL,
    "input" TEXT NOT NULL,
    "heard" TEXT,
    "reply" TEXT,
    "tools" JSONB,
    "error" TEXT,
    "model" TEXT,
    "ms" INTEGER,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiTurn_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiTurn_userId_at_idx" ON "AiTurn"("userId", "at");
CREATE INDEX "AiTurn_conversationId_idx" ON "AiTurn"("conversationId");

CREATE TABLE "AiDraft" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "conversationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "clientKey" TEXT NOT NULL,
    "voucherId" INTEGER,
    "reference" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" TEXT,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "AiDraft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AiDraft_clientKey_key" ON "AiDraft"("clientKey");
CREATE INDEX "AiDraft_userId_createdAt_idx" ON "AiDraft"("userId", "createdAt");
CREATE INDEX "AiDraft_conversationId_idx" ON "AiDraft"("conversationId");
