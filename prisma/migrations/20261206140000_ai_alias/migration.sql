-- Shop Agent: names taught by picking from a list (additive)
CREATE TABLE "AiAlias" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "said" TEXT NOT NULL,
    "targetId" INTEGER NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 1,
    "userId" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiAlias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AiAlias_kind_said_key" ON "AiAlias"("kind", "said");
