CREATE TABLE "TicketReply" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "uses" INTEGER NOT NULL DEFAULT 0,
  "createdById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TicketReply_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PortalRequestFollow" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "confirmedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PortalRequestFollow_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalRequestFollow_requestId_email_key" ON "PortalRequestFollow"("requestId", "email");
ALTER TABLE "PortalRequestFollow" ADD CONSTRAINT "PortalRequestFollow_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "PortalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
