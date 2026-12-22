import { Action, ActionPanel, Alert, confirmAlert, Detail, Icon, showToast, Toast } from "@raycast/api";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { codeBlock, isWrapped, plain } from "./markdown";
import { STATUS_TAGS } from "./status";
import {
  toT3Error,
  type Approval,
  type ApprovalOption,
  type Decision,
  type Outcome,
  type Pairing,
  type RequestRef,
  type T3Client,
  type ThreadRow,
} from "./t3";
import { OpenThreadActions } from "./t3-app";
import { shortTitle } from "./text";

/** Keeps a double press in the list from approving something nobody has seen. */
const ARM_DELAY_MS = 700;

const KIND_TITLES: Record<string, string> = {
  command: "Run a command",
  "file-read": "Read files",
  "file-change": "Change files",
  permission: "Use a tool",
  "mcp-elicitation": "Answer a tool",
};

type Answer =
  | { readonly phase: "sending" | "recorded"; readonly decision: Decision }
  | { readonly phase: "done"; readonly decision: Decision; readonly outcome: Outcome };

interface Props {
  readonly client: T3Client;
  readonly request: RequestRef;
  readonly row: ThreadRow;
  readonly pairing: Pairing;
}

export function RequestDetail({ client, request, row, pairing }: Props) {
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const [approval, setApproval] = useState<Approval>();
  const [loadError, setLoadError] = useState<string>();
  const [isArmed, setIsArmed] = useState(false);
  const [answer, setAnswer] = useState<Answer>();

  const load = useCallback(async () => {
    try {
      setApproval(await client.loadApproval(request));
      setLoadError(undefined);
    } catch (error) {
      setLoadError(toT3Error(error).message);
    }
  }, [client, request]);

  // Also reads the request again when it leaves the list, because it was answered elsewhere or expired.
  const isListed = rows.some((candidate) => candidate.approval?.requestId === request.requestId);
  useEffect(() => void load(), [load, isListed]);

  const isShown = approval !== undefined;
  useEffect(() => {
    if (!isShown) return;
    const timer = setTimeout(() => setIsArmed(true), ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isShown]);

  async function respond(shown: Approval, option: ApprovalOption) {
    const { decision, label, warning } = option;
    const isBroad = decision === "acceptForSession" || decision === "acceptAlways";
    if (warning || isBroad) {
      const isConfirmed = await confirmAlert({
        title: `${label}?`,
        message: warning ?? "The agent will not ask again for requests like this one.",
        primaryAction: { title: label, style: isBroad ? Alert.ActionStyle.Destructive : Alert.ActionStyle.Default },
      });
      if (!isConfirmed) return;
    }
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending your answer…" });
    setAnswer({ phase: "sending", decision });
    try {
      const outcome = await client.respond(shown, decision, () => {
        setAnswer({ phase: "recorded", decision });
        toast.title = "Answer recorded. Waiting for the agent…";
      });
      setAnswer({ phase: "done", decision, outcome });
      const { title, isSuccess } = describeOutcome(outcome, decision);
      toast.title = title;
      toast.style = isSuccess ? Toast.Style.Success : Toast.Style.Failure;
      if (outcome.kind === "closed" || outcome.kind === "unknown") {
        if (outcome.approval) setApproval(outcome.approval);
        // Still pending after a lost reply: the answer did not arrive, so it can be given again.
        if (outcome.approval?.status === "pending") setAnswer(undefined);
      }
    } catch (error) {
      setAnswer(undefined);
      toast.style = Toast.Style.Failure;
      toast.title = "Not answered";
      toast.message = toT3Error(error).message;
      await load();
    }
  }

  const status = rows.find(({ id }) => id === row.id)?.status ?? row.status;
  const isOpen = approval?.status === "pending" && !answer;
  const options = isOpen && isArmed && phase === "live" && client.canRespond ? approval.options : [];
  const once = options.find(({ decision }) => decision === "accept");
  const refusals = options.filter(({ decision }) => decision === "decline" || decision === "cancel");
  const broader = options.filter((option) => option !== once && !refusals.includes(option));
  const openActions = <OpenThreadActions pairing={pairing} threadId={row.id} />;

  return (
    <Detail
      navigationTitle={shortTitle(row.title)}
      isLoading={(!approval && !loadError) || (answer !== undefined && answer.phase !== "done")}
      markdown={[
        approval ? describe(approval, answer, client.canRespond) : loadError && `# Could not load this request`,
        loadError && plain(loadError),
        approval && phase !== "live" && "**Not connected to T3 Code.** You can answer once the connection is back.",
        `---\n${plain(row.title)} · ${plain(row.project)}${STATUS_TAGS[status] ? ` · **${STATUS_TAGS[status].value}**` : ""}`,
        request.threadId !== row.id && `Asked by the subagent “${plain(request.threadTitle)}”.`,
      ]
        .filter(Boolean)
        .join("\n\n")}
      actions={
        // Without actions during the delay, a held or repeated key does nothing.
        (isArmed || loadError) && (
          <ActionPanel>
            {approval && once && (
              <Action title={once.label} icon={Icon.CheckCircle} onAction={() => respond(approval, once)} />
            )}
            {!once && openActions}
            {approval &&
              refusals.map((option) => (
                <Action
                  key={option.decision}
                  title={option.label}
                  icon={Icon.XMarkCircle}
                  style={Action.Style.Destructive}
                  onAction={() => respond(approval, option)}
                />
              ))}
            {once && openActions}
            {approval && broader.length > 0 && (
              <ActionPanel.Section title="Allow More">
                {broader.map((option) => (
                  <Action
                    key={option.decision}
                    title={option.label}
                    icon={Icon.LockUnlocked}
                    onAction={() => respond(approval, option)}
                  />
                ))}
              </ActionPanel.Section>
            )}
            <ActionPanel.Section>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={load} />
            </ActionPanel.Section>
          </ActionPanel>
        )
      }
    />
  );
}

const verb = (decision: Decision | undefined) =>
  decision === "decline" ? "declined" : decision === "cancel" ? "cancelled" : decision ? "approved" : "answered";

function describeOutcome(outcome: Outcome, decision: Decision): { title: string; text: string; isSuccess: boolean } {
  const answered = verb(decision);
  switch (outcome.kind) {
    case "continued":
      return { title: `Request ${answered}. The agent continued.`, text: "", isSuccess: true };
    case "recorded":
      return {
        title: `Request ${answered}. No activity yet.`,
        text: "T3 Code recorded your answer, but the agent has not done anything visible since.",
        isSuccess: true,
      };
    case "run-ended":
      return {
        title: `Request ${answered}. The run ended.`,
        text: `Its status is “${plain(outcome.status)}”.`,
        isSuccess: decision === "decline" || decision === "cancel",
      };
    case "undelivered":
      return { title: "Answer delivery not confirmed", text: plain(outcome.message), isSuccess: false };
    case "closed":
      return { ...describeClosed(outcome.approval), isSuccess: false };
    case "unknown":
      return {
        title: outcome.approval?.status === "pending" ? "Your answer did not arrive" : "Unknown if your answer arrived",
        text: "The connection was lost while answering. Nothing is sent again by itself.",
        isSuccess: false,
      };
  }
}

function describeClosed({ status, decision }: Approval): { title: string; text: string } {
  switch (status) {
    case "resolved":
      return { title: `This request was already ${verb(decision)}`, text: "Nothing more to do here." };
    case "expired":
      return { title: "This request has expired", text: "The agent no longer waits for this answer." };
    case "cancelled":
      return { title: "This request was cancelled", text: "The agent no longer waits for this answer." };
    default:
      return { title: "This request is gone", text: "T3 Code no longer lists it." };
  }
}

function describe(approval: Approval, answer: Answer | undefined, canRespond: boolean): string {
  let heading = { title: "Approval needed", text: "" };
  if (answer?.phase === "sending") heading = { title: "Sending your answer…", text: "" };
  else if (answer?.phase === "recorded") heading = { title: "Answer recorded. Waiting for the agent…", text: "" };
  else if (answer?.phase === "done") heading = describeOutcome(answer.outcome, answer.decision);
  else if (approval.status !== "pending") heading = describeClosed(approval);

  const isOpen = approval.status === "pending" && !answer;
  const warnings = approval.options.filter(({ warning }) => warning);
  return [
    `# ${heading.title}`,
    heading.text,
    `**${plain(approval.appName ?? KIND_TITLES[approval.kind] ?? approval.kind)}**`,
    ...approval.details.map(({ label, text }) => (label ? `${plain(label)}\n\n` : "") + codeBlock(text)),
    approval.details.some(({ text }) => isWrapped(text)) && "*↳ continues the line above.*",
    approval.reason && `**Reason**\n\n${plain(approval.reason)}`,
    approval.explanation && `**Why am I being asked this?**\n\n${approval.explanation}`,
    ...warnings.map(({ label, warning }) => `**${plain(label)}:** ${plain(warning ?? "")}`),
    isOpen && approval.blocked && `**Cannot be answered here.** ${approval.blocked}`,
    isOpen &&
      !canRespond &&
      "**This connection cannot respond to approvals.** Pair again with the command shown there.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
