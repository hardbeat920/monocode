function isoWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const absolute = Math.abs(offset);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
  );
}

/**
 * Tells a session it can schedule one-time reminders through the app CLI,
 * with the app's own timezone and a due time it can compare against.
 */
export function reminderAppContext(options: { cli: string; now: Date }): string {
  const { cli, now } = options;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = `${isoWithOffset(now)}${zone ? ` (${zone})` : ""}`;
  return [
    "<pulsecode_reminders>",
    "You can schedule a one-time reminder in this conversation.",
    `  "${cli}" app reminders.set --json '{"dueAt":"<ISO-8601 date-time with offset>"}'`,
    `  "${cli}" app reminders.list --json '{}'`,
    `  "${cli}" app reminders.clear --json '{"sessionId":"...","expectedDueAt":123}'`,
    `Current time: ${time}.`,
    "Set one when the user asks for a reminder or clearly commits to revisiting something at a time; ask when the date or",
    "time is ambiguous. Reminders are one-time only: for recurring schedules, tell the user to create an Automation.",
    "Clearing another chat's reminder asks the user to confirm; report a decline. Notification delivery follows the user's",
    "project notification settings. Never say reminders are unavailable.",
    "</pulsecode_reminders>",
  ].join("\n");
}
