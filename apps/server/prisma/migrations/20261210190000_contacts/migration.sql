-- Contacts: people outside the studio. Private to whoever adds them, or shared with the studio.
CREATE TABLE "Contact" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "shared" BOOLEAN NOT NULL DEFAULT false,
  "name" TEXT NOT NULL,
  "company" TEXT NOT NULL DEFAULT '',
  "role" TEXT NOT NULL DEFAULT '',
  "emails" TEXT NOT NULL DEFAULT '[]',
  "phones" TEXT NOT NULL DEFAULT '[]',
  "website" TEXT NOT NULL DEFAULT '',
  "address" TEXT NOT NULL DEFAULT '',
  "birthday" TEXT NOT NULL DEFAULT '',
  "notes" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Contact_ownerId_idx" ON "Contact"("ownerId");
CREATE INDEX "Contact_shared_idx" ON "Contact"("shared");
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
