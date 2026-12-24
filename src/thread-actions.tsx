import {
  Action,
  Alert,
  Color,
  confirmAlert,
  getPreferenceValues,
  Icon,
  Keyboard,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { ConversationView } from "./conversation";
import { PullRequestList, PullRequestView } from "./pull-request";
import { QuestionForm } from "./question";
import { RequestDetail } from "./request";
import { SettingsForm } from "./settings-form";
import type { Pairing, T3Client, ThreadRow } from "./t3";
import { BrowserAction, DesktopAppAction } from "./t3-app";

export interface ThreadProps {
  readonly client: T3Client;
  readonly row: ThreadRow;
  readonly pairing: Pairing;
}

/** Opens what a thread waits for, if it can be answered here. */
export function RequestActions(props: ThreadProps) {
  const { approval, question } = props.row;
  return (
    <>
      {approval && (
        <Action.Push title="Review Request" icon={Icon.Eye} target={<RequestDetail {...props} request={approval} />} />
      )}
      {question && (
        <Action.Push
          title="Answer Question"
          icon={Icon.SpeechBubbleActive}
          target={<QuestionForm {...props} question={question} />}
        />
      )}
    </>
  );
}

/** `⌘R` in every view leads here, so that reading and writing always look the same. */
export function ConversationAction(props: ThreadProps) {
  return (
    <Action.Push
      title="Open Conversation"
      icon={Icon.SpeechBubble}
      shortcut={Keyboard.Shortcut.Common.Refresh}
      target={<ConversationView {...props} threadId={props.row.id} />}
    />
  );
}

/** Every way to open a thread. The one from the settings comes first, so that `↵` uses it. */
export function OpenActions(props: ThreadProps) {
  const { pairing, row } = props;
  const { threadOpenTarget } = getPreferenceValues<Preferences>();
  const conversation = <ConversationAction key="conversation" {...props} />;
  const browser = <BrowserAction key="browser" pairing={pairing} threadId={row.id} />;
  const desktop = <DesktopAppAction key="desktop" pairing={pairing} threadId={row.id} />;
  if (threadOpenTarget === "browser") return [browser, conversation, desktop];
  if (threadOpenTarget === "desktop") return [desktop, conversation, browser];
  return [conversation, browser, desktop];
}

export function SettingsAction({ client, row }: ThreadProps) {
  if (!row.settings) return null;
  return (
    <Action.Push
      title="Change Model or Access"
      icon={Icon.ComputerChip}
      shortcut={Keyboard.Shortcut.Common.Edit}
      target={<SettingsForm client={client} row={row} />}
    />
  );
}

/** Goes straight to a single pull request. Several have a list first. */
export function PullRequestAction(props: ThreadProps) {
  const { pullRequests } = props.row;
  const [first] = pullRequests;
  const isSingle = pullRequests.length === 1;
  if (!first || (isSingle && !first.ref)) return null;
  return (
    <Action.Push
      title={isSingle ? `Show Pull Request #${first.number}` : "Show Pull Requests"}
      icon={{ source: "pr-open.svg", tintColor: Color.PrimaryText }}
      shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
      target={
        isSingle && first.ref ? <PullRequestView {...props} reference={first.ref} /> : <PullRequestList {...props} />
      }
    />
  );
}

/** Asks first, because a stopped turn cannot go on where it was. */
export function StopAction({ client, row }: ThreadProps) {
  if (!row.canStop) return null;

  async function stop() {
    const isConfirmed = await confirmAlert({
      title: "Stop the agent?",
      message: `This ends the running work in “${row.title}”. Queued messages wait.`,
      icon: Icon.Stop,
      primaryAction: { title: "Stop", style: Alert.ActionStyle.Destructive },
      rememberUserChoice: true,
    });
    if (!isConfirmed) return;
    try {
      await client.stopThread(row.id);
      await showToast({ style: Toast.Style.Success, title: "Stopping the agent" });
    } catch (cause) {
      await showFailureToast(cause, { title: "Could not stop" });
    }
  }

  return (
    <Action
      title="Stop Agent"
      icon={Icon.Stop}
      style={Action.Style.Destructive}
      shortcut={{ modifiers: ["cmd", "shift"], key: "." }}
      onAction={stop}
    />
  );
}

/** Settling can be undone, so it asks nothing. */
export function SettleAction({ client, row }: ThreadProps) {
  const isSettled = row.section === "settled";
  if (!isSettled && !row.canSettle) return null;

  async function change() {
    try {
      await client.setSettled(row.id, !isSettled);
      await showToast({ style: Toast.Style.Success, title: isSettled ? "Thread unsettled" : "Thread settled" });
    } catch (cause) {
      await showFailureToast(cause, { title: isSettled ? "Could not unsettle" : "Could not settle" });
    }
  }

  return (
    <Action
      title={isSettled ? "Unsettle Thread" : "Settle Thread"}
      icon={isSettled ? Icon.ArrowCounterClockwise : Icon.CheckCircle}
      shortcut={Keyboard.Shortcut.Common.Save}
      onAction={change}
    />
  );
}
