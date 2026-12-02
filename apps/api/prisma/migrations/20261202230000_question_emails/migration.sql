-- Question Emails: who may prepare them, their sign-off line, and which emails were drafted / sent.
-- Additive only: two nullable-or-defaulted columns on users and one new table.
ALTER TABLE "users" ADD COLUMN "canSendEmails" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN "emailSignOffTitle" TEXT;

CREATE TABLE "question_email_log" (
    "id" UUID NOT NULL,
    "dayKey" TEXT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "batchKey" TEXT NOT NULL,
    "draftCreatedAt" TIMESTAMP(3),
    "draftCreatedById" UUID,
    "draftCreatedByName" TEXT,
    "sentMarkedAt" TIMESTAMP(3),
    "sentMarkedById" UUID,
    "sentMarkedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "question_email_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "question_email_log_dayKey_idx" ON "question_email_log"("dayKey");
CREATE UNIQUE INDEX "question_email_log_dayKey_groupKey_batchKey_key" ON "question_email_log"("dayKey", "groupKey", "batchKey");
