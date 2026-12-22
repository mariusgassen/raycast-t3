/** The time, with the date unless it is today. */
export function timeText(time: number): string {
  const date = new Date(time);
  const isToday = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(!isToday && { day: "numeric", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

const MAX_TITLE_LENGTH = 40;

/** A thread's title for the bottom bar, where a long one takes over. */
export function shortTitle(title: string): string {
  const characters = Array.from(title);
  return characters.length > MAX_TITLE_LENGTH ? `${characters.slice(0, MAX_TITLE_LENGTH).join("").trimEnd()}…` : title;
}
