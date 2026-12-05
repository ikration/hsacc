-- Shop Agent: how each message was handled and what Gemini cost. Additive only: new nullable or
-- defaulted columns and an index; no existing data is changed.
ALTER TABLE "AiTurn" ADD COLUMN "route" TEXT;
ALTER TABLE "AiTurn" ADD COLUMN "intent" TEXT;
ALTER TABLE "AiTurn" ADD COLUMN "aiCalls" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "inTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "outTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "thinkTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "cachedTokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "costUsd" DECIMAL(12,6) NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "aiMs" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiTurn" ADD COLUMN "state" JSONB;
CREATE INDEX "AiTurn_at_idx" ON "AiTurn"("at");
