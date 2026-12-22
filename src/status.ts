import { Color } from "@raycast/api";
import type { ThreadStatus } from "./t3";

/** The labels of T3's iOS app. A thread that is simply ready has none. */
export const STATUS_TAGS: Partial<Record<ThreadStatus, { value: string; color: Color }>> = {
  approval: { value: "Approval", color: Color.Orange },
  input: { value: "Input", color: Color.Purple },
  request: { value: "Request", color: Color.Purple },
  "setting-up": { value: "Setting up", color: Color.Blue },
  working: { value: "Working", color: Color.Blue },
  waiting: { value: "Waiting", color: Color.SecondaryText },
  failed: { value: "Failed", color: Color.Red },
  limited: { value: "Limited", color: Color.Orange },
  done: { value: "Done", color: Color.Green },
};
