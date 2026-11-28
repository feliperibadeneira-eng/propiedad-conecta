DO $$ BEGIN
  CREATE TYPE "ContactRevealDirection" AS ENUM ('BUYER_TO_AGENT', 'AGENT_TO_BUYER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ContactMethod" AS ENUM ('PHONE', 'WHATSAPP', 'EMAIL', 'OTHER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "ContactRevealEvent" (
    "id" TEXT NOT NULL,
    "leadPurchaseId" TEXT NOT NULL,
    "direction" "ContactRevealDirection" NOT NULL,
    "method" "ContactMethod" NOT NULL,
    "revealedByUserId" TEXT NOT NULL,
    "revealedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContactRevealEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ContactRevealEvent_leadPurchaseId_idx" ON "ContactRevealEvent"("leadPurchaseId");
CREATE UNIQUE INDEX IF NOT EXISTS "ContactRevealEvent_leadPurchaseId_direction_method_key" ON "ContactRevealEvent"("leadPurchaseId", "direction", "method");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'ContactRevealEvent'
      AND column_name = 'authorizedByUserId'
  ) THEN
    CREATE INDEX IF NOT EXISTS "ContactRevealEvent_revealedByUserId_idx" ON "ContactRevealEvent"("revealedByUserId");
  END IF;
END $$;

DO $$ BEGIN
  ALTER TABLE "ContactRevealEvent" ADD CONSTRAINT "ContactRevealEvent_leadPurchaseId_fkey"
    FOREIGN KEY ("leadPurchaseId") REFERENCES "LeadPurchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "ContactRevealEvent" ADD CONSTRAINT "ContactRevealEvent_revealedByUserId_fkey"
    FOREIGN KEY ("revealedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
