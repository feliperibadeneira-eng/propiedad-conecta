-- CreateEnum
CREATE TYPE "EvidenceFileStatus" AS ENUM ('UPLOADING', 'AVAILABLE', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "EvidenceScanStatus" AS ENUM ('NOT_SCANNED');

-- CreateTable
CREATE TABLE "EvidenceFile" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "status" "EvidenceFileStatus" NOT NULL DEFAULT 'UPLOADING',
    "scanStatus" "EvidenceScanStatus" NOT NULL DEFAULT 'NOT_SCANNED',
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "availableAt" TIMESTAMP(3),
    "deletionRequestedAt" TIMESTAMP(3),
    "deletionRequestedByUserId" TEXT,
    "deletionReason" TEXT,
    "lastDeletionError" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByUserId" TEXT,

    CONSTRAINT "EvidenceFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EvidenceFile_storageKey_key" ON "EvidenceFile"("storageKey");

-- CreateIndex
CREATE INDEX "EvidenceFile_refundRequestId_idx" ON "EvidenceFile"("refundRequestId");

-- CreateIndex
CREATE INDEX "EvidenceFile_status_idx" ON "EvidenceFile"("status");

-- AddForeignKey
ALTER TABLE "EvidenceFile" ADD CONSTRAINT "EvidenceFile_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceFile" ADD CONSTRAINT "EvidenceFile_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceFile" ADD CONSTRAINT "EvidenceFile_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
