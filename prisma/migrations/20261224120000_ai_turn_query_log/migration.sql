-- Shop Agent question log: the predefined queries run for each message (with filters, rows, time, success). Additive only.
ALTER TABLE "AiTurn" ADD COLUMN "query" JSONB;
ALTER TABLE "AiTurn" ADD COLUMN "queryMs" INTEGER;
