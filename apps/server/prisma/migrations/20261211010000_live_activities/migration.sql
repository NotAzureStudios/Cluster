-- Meeting countdowns on iPhones: the push-to-start token per device, and each running activity.
ALTER TABLE "PushDevice" ADD COLUMN "liveActivityToken" TEXT;

CREATE TABLE "LiveActivity" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "pushDeviceId" TEXT NOT NULL,
  "calendarEventId" TEXT,
  "occurrenceStartsAt" TIMESTAMP(3) NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "phase" TEXT NOT NULL DEFAULT 'upcoming',
  "updateToken" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LiveActivity_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LiveActivity_device_event_occurrence_key" ON "LiveActivity"("pushDeviceId", "calendarEventId", "occurrenceStartsAt");
CREATE INDEX "LiveActivity_phase_startsAt_idx" ON "LiveActivity"("phase", "startsAt");
ALTER TABLE "LiveActivity" ADD CONSTRAINT "LiveActivity_pushDeviceId_fkey" FOREIGN KEY ("pushDeviceId") REFERENCES "PushDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveActivity" ADD CONSTRAINT "LiveActivity_calendarEventId_fkey" FOREIGN KEY ("calendarEventId") REFERENCES "CalendarEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
