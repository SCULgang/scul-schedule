// Calendar exports for a schedule with a picked date: an .ics file and a Google Calendar link.
import { type Schedule, SLOT_HOURS } from "./api";
import { TIME_ZONE } from "./dates";

function times({ chosen }: Schedule) {
  if (!chosen) throw new Error("No date has been picked");
  const day = chosen.day.replaceAll("-", "");
  return SLOT_HOURS[chosen.slot].map((h) => `${day}T${String(h).padStart(2, "0")}0000`);
}

const escape = (text: string) => text.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\n");

/** Lines can be at most 75 bytes; longer ones continue on the next line after a space. */
function fold(line: string) {
  const bytes = new TextEncoder();
  let out = "";
  let length = 0;
  for (const char of line) {
    const size = bytes.encode(char).length;
    if (length + size > 75) {
      out += "\r\n ";
      length = 1;
    }
    out += char;
    length += size;
  }
  return out;
}

export function toIcs(schedule: Schedule, now = new Date()) {
  const [start, end] = times(schedule);
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//SCUL//Schedule//EN",
      "BEGIN:VEVENT",
      `UID:${schedule.id}@schedule.scul.org`,
      `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d+/g, "")}`,
      `DTSTART;TZID=${TIME_ZONE}:${start}`,
      `DTEND;TZID=${TIME_ZONE}:${end}`,
      `SUMMARY:${escape(schedule.title)}`,
      ...(schedule.note ? [`DESCRIPTION:${escape(schedule.note)}`] : []),
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(fold)
      .join("\r\n") + "\r\n"
  );
}

export function downloadIcs(schedule: Schedule) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([toIcs(schedule)], { type: "text/calendar;charset=utf-8" }));
  a.download = `scul-${schedule.chosen?.day}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function googleCalendarLink(schedule: Schedule) {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: schedule.title,
    dates: times(schedule).join("/"),
    ctz: TIME_ZONE,
  });
  if (schedule.note) params.set("details", schedule.note);
  return `https://calendar.google.com/calendar/render?${params}`;
}
