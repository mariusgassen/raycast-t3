import { Action, Icon, Keyboard } from "@raycast/api";
import { ConversationView } from "./conversation";
import { QuestionForm } from "./question";
import { RequestDetail } from "./request";
import type { Pairing, T3Client, ThreadRow } from "./t3";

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
