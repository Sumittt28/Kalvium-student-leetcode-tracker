-- Pace review: mentor-facing flags for unusually fast accepts, plus a small difficulty cache.
-- Additive only: two enums and two new tables. No existing table is altered.
-- CreateEnum
CREATE TYPE "PaceTier" AS ENUM ('REVIEW', 'HIGH');

-- CreateEnum
CREATE TYPE "PaceReviewStatus" AS ENUM ('OPEN', 'REVIEWED', 'FALSE_POSITIVE', 'CONFIRMED');

-- CreateTable
CREATE TABLE "pace_flags" (
    "id" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "dayKey" TEXT NOT NULL,
    "tier" "PaceTier" NOT NULL,
    "firstTryAccepts" INTEGER NOT NULL,
    "fastFirstTry" INTEGER NOT NULL,
    "fastShare" DOUBLE PRECISION NOT NULL,
    "burstSize" INTEGER NOT NULL,
    "clusterCount" INTEGER NOT NULL,
    "evidence" JSONB NOT NULL,
    "status" "PaceReviewStatus" NOT NULL DEFAULT 'OPEN',
    "reviewedById" UUID,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pace_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "problem_difficulties" (
    "titleSlug" TEXT NOT NULL,
    "difficulty" "Difficulty" NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "problem_difficulties_pkey" PRIMARY KEY ("titleSlug")
);

-- CreateIndex
CREATE INDEX "pace_flags_dayKey_idx" ON "pace_flags"("dayKey");

-- CreateIndex
CREATE UNIQUE INDEX "pace_flags_studentId_dayKey_key" ON "pace_flags"("studentId", "dayKey");

-- AddForeignKey
ALTER TABLE "pace_flags" ADD CONSTRAINT "pace_flags_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
