-- iPhones that receive a person's notifications, each tied to the session that registered it.
CREATE TABLE "PushDevice" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT,
  "token" TEXT NOT NULL,
  "platform" TEXT NOT NULL DEFAULT 'ios',
  "environment" TEXT NOT NULL,
  "bundleId" TEXT NOT NULL DEFAULT '',
  "deviceName" TEXT NOT NULL DEFAULT '',
  "lastSentAt" TIMESTAMP(3),
  "failureReason" TEXT,
  "disabledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PushDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PushDevice_token_key" ON "PushDevice"("token");
CREATE INDEX "PushDevice_userId_disabledAt_idx" ON "PushDevice"("userId", "disabledAt");
ALTER TABLE "PushDevice" ADD CONSTRAINT "PushDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
