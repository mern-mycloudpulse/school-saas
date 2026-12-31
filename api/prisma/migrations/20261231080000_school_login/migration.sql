-- AlterTable
ALTER TABLE "SchoolUser" ADD COLUMN     "failedAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lockedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SchoolSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "ip" TEXT,
    "device" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SchoolSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SchoolLoginChallenge" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sends" INTEGER NOT NULL DEFAULT 1,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SchoolLoginChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SchoolLoginEvent" (
    "id" BIGSERIAL NOT NULL,
    "userId" UUID,
    "schoolId" UUID,
    "email" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "newDevice" BOOLEAN NOT NULL DEFAULT false,
    "ip" TEXT,
    "device" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SchoolLoginEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SchoolSession_tokenHash_key" ON "SchoolSession"("tokenHash");

-- CreateIndex
CREATE INDEX "SchoolSession_userId_idx" ON "SchoolSession"("userId");

-- CreateIndex
CREATE INDEX "SchoolLoginChallenge_userId_idx" ON "SchoolLoginChallenge"("userId");

-- CreateIndex
CREATE INDEX "SchoolLoginEvent_userId_idx" ON "SchoolLoginEvent"("userId");

-- CreateIndex
CREATE INDEX "SchoolLoginEvent_schoolId_at_idx" ON "SchoolLoginEvent"("schoolId", "at");

-- AddForeignKey
ALTER TABLE "SchoolSession" ADD CONSTRAINT "SchoolSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "SchoolUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SchoolLoginChallenge" ADD CONSTRAINT "SchoolLoginChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "SchoolUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SchoolLoginEvent" ADD CONSTRAINT "SchoolLoginEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "SchoolUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed to Supabase's public Data API, like every other table.
ALTER TABLE "SchoolSession" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SchoolLoginChallenge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SchoolLoginEvent" ENABLE ROW LEVEL SECURITY;
