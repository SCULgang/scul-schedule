// Calendar exports for a schedule with a picked date: an .ics file and a Google Calendar link.
// A time slot with hours becomes a timed event in SCUL's time zone; one without, an all-day event.
import type { Schedule } from "./api";
import { addDays, findSlot, TIME_ZONE } from "./dates";

function times(schedule: Schedule) {
  const { chosen } = schedule;
  if (!chosen) throw new Error("No date has been picked");
  const day = chosen.day.replaceAll("-", "");
  const { start, end, overnight } = findSlot(schedule, chosen.slot);
  // An overnight time ends the next day.
  const endDay = overnight ? addDays(chosen.day, 1).replaceAll("-", "") : day;
  if (start && end) return { allDay: false, start: `${day}T${start.replace(":", "")}00`, end: `${endDay}T${end.replace(":", "")}00` };
  return { allDay: true, start: day, end: addDays(chosen.day, 1).replaceAll("-", "") };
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
  const { allDay, start, end } = times(schedule);
  const at = allDay ? ";VALUE=DATE" : `;TZID=${TIME_ZONE}`;
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//SCUL//Schedule//EN",
      "BEGIN:VEVENT",
      `UID:${schedule.id}@schedule.scul.org`,
      `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d+/g, "")}`,
      `DTSTART${at}:${start}`,
      `DTEND${at}:${end}`,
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
  const { allDay, start, end } = times(schedule);
  const params = new URLSearchParams({ action: "TEMPLATE", text: schedule.title, dates: `${start}/${end}` });
  if (!allDay) params.set("ctz", TIME_ZONE);
  if (schedule.note) params.set("details", schedule.note);
  return `https://calendar.google.com/calendar/render?${params}`;
}
