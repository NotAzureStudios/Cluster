-- Phone keys that sign after Face ID, accepted in place of the security PIN for everyday actions.
CREATE TABLE "BiometricKey" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "publicKeySpki" TEXT NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BiometricKey_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BiometricKey_userId_revokedAt_idx" ON "BiometricKey"("userId", "revokedAt");
ALTER TABLE "BiometricKey" ADD CONSTRAINT "BiometricKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
