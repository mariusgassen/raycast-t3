import { Color, type List } from "@raycast/api";
import { combinedState, type PullRequest, type PullRequestState, type ThreadStatus } from "./t3";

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

/** The colors of T3's web app. The icons are drawn for this extension. */
export const PULL_REQUEST_STATES: Record<
  PullRequestState,
  { readonly title: string; readonly icon: string; color: Color }
> = {
  open: { title: "Open", icon: "pr-open.svg", color: Color.Green },
  draft: { title: "Draft", icon: "pr-draft.svg", color: Color.SecondaryText },
  closed: { title: "Closed", icon: "pr-closed.svg", color: Color.Red },
  merged: { title: "Merged", icon: "pr-merged.svg", color: Color.Purple },
};

/** One badge, as in T3: the number of a single pull request, or how many there are. */
export function pullRequestBadge(pullRequests: readonly PullRequest[]): List.Item.Accessory[] {
  const [first] = pullRequests;
  if (!first) return [];
  const state = combinedState(pullRequests);
  const { icon, color } = state ? PULL_REQUEST_STATES[state] : { icon: "pr-open.svg", color: Color.SecondaryText };
  const lines = pullRequests.map(({ number, state, title, checks }) =>
    [
      `#${number} ${state ? PULL_REQUEST_STATES[state].title : "Status unknown"}`,
      (state === "open" || state === "draft") && checks && `Checks ${checks}`,
      title,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return [
    {
      icon: { source: icon, tintColor: color },
      text: { value: pullRequests.length > 1 ? `+${pullRequests.length}` : `#${first.number}`, color },
      tooltip: lines.join("\n"),
    },
  ];
}
