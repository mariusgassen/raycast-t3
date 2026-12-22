import { asArray, asRecord, asString, type JsonRecord } from "./json";
import type { RequestRef } from "./threads";

export type Decision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
export type RequestStatus = "pending" | "resolved" | "expired" | "cancelled" | "missing";

export interface ApprovalOption {
  readonly decision: Decision;
  readonly label: string;
  readonly warning?: string;
}

export interface Approval extends RequestRef {
  readonly status: RequestStatus;
  readonly decision: Decision | undefined;
  readonly kind: string;
  /** Everything the approval would allow, ready to display. */
  readonly details: readonly { readonly label: string; readonly text: string }[];
  readonly reason?: string;
  readonly appName?: string;
  readonly explanation?: string;
  /** Empty when `blocked` is set. */
  readonly options: readonly ApprovalOption[];
  /** Why this request cannot be answered from here. */
  readonly blocked?: string;
}

const DECISIONS: readonly string[] = ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"];
const STATUSES: readonly string[] = ["pending", "resolved", "expired", "cancelled"];
const MAX_TEXT_LENGTH = 100_000;

/** T3's own choices, for a provider that sends none. */
const DEFAULT_OPTIONS: readonly ApprovalOption[] = [
  { decision: "accept", label: "Allow Once" },
  { decision: "acceptForSession", label: "Allow Session" },
  { decision: "decline", label: "Decline" },
];

const EXPLANATIONS: Record<string, string> = {
  ask_rule:
    "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks.",
  provider_check:
    "Full access skips approvals, but the agent still stops for a few safety checks of its own. Approve it only if it is what you expect.",
};

// A joiner between two emoji and a selector after one belong to the emoji. Any other invisible
// or direction-changing character can make a command look like a different one.
const EMOJI = String.raw`\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?`;
const EMOJI_OR_UNDRAWN = new RegExp(
  String.raw`${EMOJI}(?:\u200D${EMOJI})*|[\0-\x08\x0B-\x1F\x7F-\x9F\p{Zl}\p{Zp}\p{Cf}\p{Default_Ignorable_Code_Point}]`,
  "gu",
);
const IS_EMOJI = /^\p{Extended_Pictographic}/u;

/** The text with each character a screen would not draw replaced by its name. */
export const visibleText = (text: string) =>
  text.replace(EMOJI_OR_UNDRAWN, (match) =>
    IS_EMOJI.test(match) ? match : `⟨U+${match.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

function decodeOptions(value: unknown): readonly ApprovalOption[] {
  if (value === undefined) return DEFAULT_OPTIONS;
  return asArray(value).flatMap((entry) => {
    const option = asRecord(entry);
    const decision = asString(option?.decision);
    const label = asString(option?.label);
    // Changing a project's rules needs the settings scope, which this client never asks for.
    if (!option || !decision || !label || !DECISIONS.includes(decision) || option.scope === "project") return [];
    if (option.warning !== undefined && typeof option.warning !== "string") return [];
    const warning = asString(option.warning);
    return [
      { decision: decision as Decision, label: visibleText(label), ...(warning && { warning: visibleText(warning) }) },
    ];
  });
}

function decodeDetails(item: JsonRecord | undefined): Approval["details"] {
  if (item?.pushHooks === undefined) {
    const prompt = asString(item?.prompt);
    return prompt?.trim() ? [{ label: "", text: visibleText(prompt) }] : [];
  }
  const hooks = asRecord(item.pushHooks);
  const branch = asString(hooks?.branch);
  const files = asArray(hooks?.files).map(asString);
  const commands = asArray(hooks?.commands).map((entry) => {
    const command = asRecord(entry);
    const [name, text] = [asString(command?.name), asString(command?.command)];
    return name && text ? { label: `Configured hook: ${visibleText(name)}`, text: visibleText(text) } : undefined;
  });
  // Leaving out an entry this client cannot read would hide part of what would run.
  if (!branch || files.includes(undefined) || commands.includes(undefined)) return [];
  return [
    { label: "Branch", text: visibleText(branch) },
    ...files.map((file) => ({ label: "Hook file", text: visibleText(file ?? "") })),
    ...commands.filter((command) => command !== undefined),
  ];
}

/** Reads one request from a thread's bounded snapshot. */
export function decodeApproval(ref: RequestRef, snapshot: unknown): Approval {
  const projection = asRecord(asRecord(snapshot)?.projection);
  const request = asArray(projection?.runtimeRequests)
    .map(asRecord)
    .find((candidate) => candidate?.id === ref.requestId);
  const item = [
    ...asArray(projection?.turnItems),
    ...asArray(projection?.visibleTurnItems).map((row) => asRecord(row)?.item),
  ]
    .map(asRecord)
    .findLast((candidate) => candidate?.type === "approval_request" && candidate.requestId === ref.requestId);

  const status = asString(request?.status);
  const decision = asString(request?.decision);
  const details = decodeDetails(item);
  const options = decodeOptions(item?.options);
  const [reason, appName] = [asString(item?.reason), asString(item?.appName)];
  const explanation = EXPLANATIONS[asString(item?.fullAccessOverride) ?? ""];

  let blocked: string | undefined;
  if (asRecord(request?.responseCapability)?.type !== "live") {
    blocked = "The provider process for this request is no longer available. Interrupt or restart the run to continue.";
  } else if (details.length === 0) {
    blocked = "T3 Code did not send the full text of this request, so it cannot be approved here.";
  } else if (details.reduce((length, { text }) => length + text.length, 0) > MAX_TEXT_LENGTH) {
    blocked = "This request is too long to show in full, so it cannot be approved here.";
  } else if (options.length === 0) {
    blocked = "This request offers no answer that this extension supports.";
  }

  return {
    ...ref,
    status: status && STATUSES.includes(status) ? (status as RequestStatus) : "missing",
    decision: decision && DECISIONS.includes(decision) ? (decision as Decision) : undefined,
    kind: asString(item?.requestKind) ?? asString(request?.kind) ?? "request",
    details,
    options: blocked ? [] : options,
    ...(blocked && { blocked }),
    ...(reason && { reason: visibleText(reason) }),
    ...(appName && { appName: visibleText(appName) }),
    ...(explanation && { explanation }),
  };
}
