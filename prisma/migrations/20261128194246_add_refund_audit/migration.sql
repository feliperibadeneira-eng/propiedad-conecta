-- CreateTable
CREATE TABLE "RefundAudit" (
    "refundRequestId" TEXT NOT NULL,
    "reviewedClaimInfo" BOOLEAN NOT NULL DEFAULT false,
    "reviewedOriginalRequest" BOOLEAN NOT NULL DEFAULT false,
    "reviewedConversation" BOOLEAN NOT NULL DEFAULT false,
    "reviewedOperationHistory" BOOLEAN NOT NULL DEFAULT false,
    "reviewedContactReveal" BOOLEAN NOT NULL DEFAULT false,
    "reviewedPaymentAndCredits" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "completedByUserId" TEXT,

    CONSTRAINT "RefundAudit_pkey" PRIMARY KEY ("refundRequestId")
);

-- CreateIndex
CREATE INDEX "RefundAudit_completedAt_idx" ON "RefundAudit"("completedAt");

-- AddForeignKey
ALTER TABLE "RefundAudit" ADD CONSTRAINT "RefundAudit_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundAudit" ADD CONSTRAINT "RefundAudit_completedByUserId_fkey" FOREIGN KEY ("completedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
