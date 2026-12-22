/** T3's `timestampFormat`. `locale` follows the system. */
export type TimeFormat = "locale" | "12-hour" | "24-hour";

/** The time, with the date unless it is today. */
export function timeText(time: number, format: TimeFormat, locale?: string): string {
  const date = new Date(time);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(locale, {
    ...(!isToday && { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
    ...(format !== "locale" && { hourCycle: format === "12-hour" ? "h12" : "h23" }),
  });
}

const MAX_TITLE_LENGTH = 40;

/** A thread's title for the bottom bar, where a long one takes over. */
export function shortTitle(title: string): string {
  const characters = Array.from(title);
  return characters.length > MAX_TITLE_LENGTH ? `${characters.slice(0, MAX_TITLE_LENGTH).join("").trimEnd()}…` : title;
}
