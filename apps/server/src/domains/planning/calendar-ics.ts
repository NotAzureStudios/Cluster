// iCalendar output shared by the API feed and personal subscriptions.
function icsEscape(value: unknown) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function icsDate(value: Date | string, allDay = false) {
  const date = new Date(value);
  if (allDay) return date.toISOString().slice(0, 10).replace(/-/g, "");
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function serializeIcs(events: any[], name = "Cluster") {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cluster//Calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsEscape(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H"];
  for (const event of events) {
    lines.push("BEGIN:VEVENT", `UID:${icsEscape(event.id)}@cluster`, `DTSTAMP:${icsDate(event.updatedAt || event.createdAt || new Date())}`);
    lines.push(event.allDay ? `DTSTART;VALUE=DATE:${icsDate(event.startsAt, true)}` : `DTSTART:${icsDate(event.startsAt)}`);
    if (event.endsAt) lines.push(event.allDay ? `DTEND;VALUE=DATE:${icsDate(event.endsAt, true)}` : `DTEND:${icsDate(event.endsAt)}`);
    lines.push(`SUMMARY:${icsEscape(event.title)}`);
    if (event.description) lines.push(`DESCRIPTION:${icsEscape(event.description)}`);
    if (event.location) lines.push(`LOCATION:${icsEscape(event.location)}`);
    if (event.externalUrl) lines.push(`URL:${icsEscape(event.externalUrl)}`);
    if (event.recurrenceRule) lines.push(`RRULE:${String(event.recurrenceRule).replace(/^RRULE:/i, "").replace(/[\r\n]/g, "")}`);
    lines.push(`STATUS:${String(event.status || "scheduled").toLowerCase() === "cancelled" ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}
