import {
  Action,
  ActionPanel,
  Alert,
  Color,
  confirmAlert,
  Detail,
  getPreferenceValues,
  Icon,
  Keyboard,
  List,
  showToast,
  Toast,
  type Image,
} from "@raycast/api";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { formatted, plain } from "./markdown";
import { PullRequestForm } from "./pull-request-form";
import { PULL_REQUEST_STATES } from "./status";
import {
  toT3Error,
  visibleText,
  type CheckStatus,
  type MergeMethod,
  type PullRequest,
  type PullRequestChange,
  type PullRequestComment,
  type PullRequestComments,
  type PullRequestDetail,
  type PullRequestRef,
  type T3Client,
} from "./t3";
import type { ThreadProps } from "./thread-actions";
import { timeText } from "./text";

const MAX_CHECKS = 30;
const MAX_COMMENTS = 30;
const MAX_TEXT_LENGTH = 20_000;
const MAX_COMMENT_LENGTH = 3_000;

const MERGE_TITLES: Record<MergeMethod, string> = {
  squash: "Squash and Merge",
  merge: "Create a Merge Commit",
  rebase: "Rebase and Merge",
  "fast-forward": "Fast-Forward",
};

const CHECKS: Record<CheckStatus, { readonly title: string; readonly icon: Image.ImageLike }> = {
  failure: { title: "Failed", icon: { source: Icon.XMarkCircle, tintColor: Color.Red } },
  cancelled: { title: "Cancelled", icon: { source: Icon.MinusCircle, tintColor: Color.Red } },
  "action-required": { title: "Needs action", icon: { source: Icon.ExclamationMark, tintColor: Color.Orange } },
  pending: { title: "Running", icon: { source: Icon.CircleProgress, tintColor: Color.Blue } },
  success: { title: "Passed", icon: { source: Icon.CheckCircle, tintColor: Color.Green } },
  neutral: { title: "Neutral", icon: Icon.Circle },
  skipped: { title: "Skipped", icon: Icon.ArrowRightCircle },
  unknown: { title: "Unknown", icon: Icon.QuestionMarkCircle },
};

const REVIEWS = {
  approved: { value: "Approved", color: Color.Green },
  "changes-requested": { value: "Changes requested", color: Color.Red },
  "review-required": { value: "Review required", color: Color.Orange },
};
const VERDICTS = { approved: "Approved", "changes-requested": "Requested changes", dismissed: "Dismissed review" };

const commits = (count: number) => `${count} ${count === 1 ? "commit" : "commits"}`;
const isSame = (a: PullRequestRef | undefined, b: PullRequestRef) =>
  a?.number === b.number && a.repository === b.repository && a.host === b.host;

function useRow({ client, row }: ThreadProps) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  return { phase: state.phase, row: state.rows.find(({ id }) => id === row.id) ?? row };
}

/** For a thread with several pull requests. */
export function PullRequestList(props: ThreadProps) {
  const { row, phase } = useRow(props);
  return (
    <List navigationTitle="Pull Requests" isLoading={phase !== "live"}>
      {row.pullRequests.map((pullRequest) => {
        const { number, ref, url, state, title } = pullRequest;
        const shown = state && PULL_REQUEST_STATES[state];
        return (
          <List.Item
            key={url ?? `${ref?.repository}#${number}`}
            title={title ?? `Pull Request #${number}`}
            subtitle={[`#${number}`, ref?.repository].filter(Boolean).join(" · ")}
            icon={{ source: shown?.icon ?? "pr-open.svg", tintColor: shown?.color ?? Color.SecondaryText }}
            accessories={[
              ...(pullRequest.checks ? [{ text: `Checks ${pullRequest.checks}` }] : []),
              ...(shown ? [{ tag: { value: shown.title, color: shown.color } }] : []),
            ]}
            actions={
              <ActionPanel>
                {ref && (
                  <Action.Push
                    title="Show Pull Request"
                    icon={Icon.Eye}
                    target={<PullRequestView {...props} reference={ref} />}
                  />
                )}
                <LinkActions url={url} />
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}

function LinkActions({ url }: { readonly url: string | undefined }) {
  if (!url) return null;
  return (
    <>
      <Action.OpenInBrowser title="Open in Browser" shortcut={{ modifiers: ["cmd"], key: "b" }} url={url} />
      <Action.CopyToClipboard title="Copy Link" shortcut={Keyboard.Shortcut.Common.Copy} content={url} />
    </>
  );
}

/** Reads a pull request, and again whenever T3 reports a change of it. */
function usePullRequest(client: T3Client, reference: PullRequestRef, isLive: boolean, link: PullRequest | undefined) {
  const [detail, setDetail] = useState<PullRequestDetail>();
  const [comments, setComments] = useState<PullRequestComments>();
  const [error, setError] = useState<string>();
  const [commentsError, setCommentsError] = useState<string>();
  const [isLoading, setIsLoading] = useState(true);
  const latest = useRef(0);

  const load = useCallback(
    async (isFresh = false) => {
      const attempt = ++latest.current;
      const isCurrent = () => attempt === latest.current;
      setIsLoading(true);
      try {
        const next = await client.loadPullRequest(reference, isFresh);
        if (!isCurrent()) return;
        setDetail(next);
        setError(undefined);
        try {
          const loaded = await client.loadPullRequestComments(reference);
          if (!isCurrent()) return;
          setComments(loaded);
          setCommentsError(undefined);
        } catch (cause) {
          if (isCurrent()) setCommentsError(toT3Error(cause).message);
        }
      } catch (cause) {
        if (isCurrent()) setError(toT3Error(cause).message);
      } finally {
        if (isCurrent()) setIsLoading(false);
      }
    },
    [client, reference],
  );

  const reported = JSON.stringify(link);
  useEffect(() => {
    if (isLive) void load();
  }, [isLive, load, reported]);
  useEffect(() => () => void (latest.current = -1), []);

  return { detail, comments, error, commentsError, isLoading, load };
}

interface ViewProps extends ThreadProps {
  readonly reference: PullRequestRef;
}

export function PullRequestView({ reference: initialReference, ...props }: ViewProps) {
  const { client, pairing } = props;
  // The list makes a new object on every update.
  const [reference] = useState(initialReference);
  const { row, phase } = useRow(props);
  const isLive = phase === "live";
  const link = row.pullRequests.find(({ ref }) => isSame(ref, reference));
  const { detail, comments, error, commentsError, isLoading, load } = usePullRequest(client, reference, isLive, link);
  const [isChanging, setIsChanging] = useState(false);
  const isBusy = useRef(false);

  async function change(next: PullRequestChange, done: string) {
    if (!detail || isBusy.current) return;
    isBusy.current = true;
    setIsChanging(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending…" });
    try {
      const isAccepted = (await client.changePullRequest(detail, next)) === "accepted";
      toast.style = isAccepted ? Toast.Style.Success : Toast.Style.Failure;
      toast.title = isAccepted ? done : "Unknown if that worked";
      if (!isAccepted) toast.message = "Look at the pull request before you try again.";
      // The host updates a branch in the background, so T3's own copy would be old.
      void load(!isAccepted || next.action === "update-branch");
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Not changed";
      toast.message = visibleText(toT3Error(cause).message);
      void load(true);
    } finally {
      isBusy.current = false;
      setIsChanging(false);
    }
  }

  async function merge(shown: PullRequestDetail, mergeMethod: MergeMethod, isLater: boolean) {
    const isConfirmed = await confirmAlert({
      title: `${isLater ? "Turn on auto-merge for" : "Merge"} #${reference.number}?`,
      message: [
        `“${shown.title}” into ${shown.baseBranch}, with “${MERGE_TITLES[mergeMethod]}”.`,
        isLater && "The host merges it once its requirements are met.",
        ...openPoints(shown),
      ]
        .filter(Boolean)
        .join("\n"),
      icon: { source: "pr-merged.svg", tintColor: Color.Purple },
      primaryAction: { title: isLater ? "Turn On" : "Merge" },
    });
    if (!isConfirmed) return;
    if (isLater) await change({ action: "enable-auto-merge", mergeMethod }, "Auto-merge is on");
    else await change({ action: "merge", mergeMethod }, "Pull request merged");
  }

  async function close() {
    const isConfirmed = await confirmAlert({
      title: `Close #${reference.number}?`,
      message: "This closes the pull request without merging it. You can reopen it.",
      primaryAction: { title: "Close", style: Alert.ActionStyle.Destructive },
    });
    if (isConfirmed) await change({ action: "close" }, "Pull request closed");
  }

  const offers = isLive && client.canChangePullRequests && !isChanging ? detail?.offers : undefined;
  const writeForm = (kind: "comment" | "approve" | "request-changes") =>
    detail && (
      <PullRequestForm client={client} pairing={pairing} detail={detail} kind={kind} onSent={() => void load()} />
    );
  const [firstVerdict] = offers?.review ?? [];
  const checksWithPage = detail?.checks.filter(({ url }) => url) ?? [];

  return (
    <Detail
      navigationTitle={isLive ? `Pull Request #${reference.number}` : "Reconnecting…"}
      isLoading={isLoading || isChanging || !isLive}
      markdown={[
        `# ${plain(detail?.title ?? link?.title ?? `Pull Request #${reference.number}`)}`,
        error && `**Could not ${detail ? "refresh" : "load"} this pull request.** ${plain(visibleText(error))}`,
        detail &&
          !client.canChangePullRequests &&
          "*This connection can only read pull requests. To change them, choose “Change Server” in the thread list and pair again.*",
        detail && describe(detail, comments, commentsError),
      ]
        .filter(Boolean)
        .join("\n\n")}
      metadata={detail && <Metadata detail={detail} />}
      actions={
        <ActionPanel>
          <LinkActions url={detail?.url ?? link?.url} />
          {checksWithPage.length > 0 && (
            <ActionPanel.Submenu
              title="Open Check"
              icon={Icon.List}
              shortcut={{ modifiers: ["cmd", "shift"], key: "k" }}
            >
              {checksWithPage.map(
                ({ name, status, url }, index) =>
                  url && (
                    <Action.OpenInBrowser
                      key={index}
                      title={`${name} · ${CHECKS[status].title}`}
                      icon={CHECKS[status].icon}
                      url={url}
                    />
                  ),
              )}
            </ActionPanel.Submenu>
          )}
          {detail && offers && (
            <ActionPanel.Section title={`#${reference.number}`}>
              {offers.merge.length > 0 && (
                <ActionPanel.Submenu
                  title="Merge"
                  icon={{ source: "pr-merged.svg", tintColor: Color.PrimaryText }}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
                >
                  {offers.merge.map((method) => (
                    <Action key={method} title={MERGE_TITLES[method]} onAction={() => merge(detail, method, false)} />
                  ))}
                </ActionPanel.Submenu>
              )}
              {offers.enableAutoMerge.length > 0 && (
                <ActionPanel.Submenu title="Turn on Auto-Merge" icon={Icon.Clock}>
                  {offers.enableAutoMerge.map((method) => (
                    <Action key={method} title={MERGE_TITLES[method]} onAction={() => merge(detail, method, true)} />
                  ))}
                </ActionPanel.Submenu>
              )}
              {offers.disableAutoMerge && (
                <Action
                  title="Turn off Auto-Merge"
                  icon={Icon.Clock}
                  onAction={() => change({ action: "disable-auto-merge" }, "Auto-merge is off")}
                />
              )}
              {offers.comment && (
                <Action.Push
                  title="Write Comment"
                  icon={Icon.SpeechBubble}
                  shortcut={Keyboard.Shortcut.Common.New}
                  target={writeForm("comment")}
                />
              )}
              {firstVerdict && (
                <Action.Push
                  title="Write Review"
                  icon={Icon.Eye}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
                  target={writeForm(firstVerdict)}
                />
              )}
              {offers.update.map((updateMethod) => (
                <Action
                  key={updateMethod}
                  title={updateMethod === "rebase" ? "Update Branch by Rebase" : "Update Branch"}
                  icon={Icon.ArrowDownCircle}
                  onAction={() => change({ action: "update-branch", updateMethod }, "Updating the branch")}
                />
              ))}
              {offers.ready && (
                <Action
                  title="Mark as Ready for Review"
                  icon={Icon.CheckCircle}
                  onAction={() => change({ action: "ready" }, "Ready for review")}
                />
              )}
              {offers.draft && (
                <Action
                  title="Convert to Draft"
                  icon={Icon.Pencil}
                  onAction={() => change({ action: "draft" }, "Converted to draft")}
                />
              )}
              {offers.reopen && (
                <Action
                  title="Reopen"
                  icon={Icon.ArrowCounterClockwise}
                  onAction={() => change({ action: "reopen" }, "Pull request reopened")}
                />
              )}
              {offers.close && (
                <Action title="Close" icon={Icon.XMarkCircle} style={Action.Style.Destructive} onAction={close} />
              )}
            </ActionPanel.Section>
          )}
          {isLive && (
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => load(true)}
            />
          )}
        </ActionPanel>
      }
    />
  );
}

/** What speaks against merging now. The host decides whether it matters. */
function openPoints({ checks, reviewDecision, behindBy }: PullRequestDetail): string[] {
  const count = (...statuses: CheckStatus[]) => checks.filter(({ status }) => statuses.includes(status)).length;
  const failed = count("failure", "cancelled");
  const open = count("pending", "action-required", "unknown");
  return [
    failed > 0 && `Checks that failed: ${failed}.`,
    open > 0 && `Checks that are not done: ${open}.`,
    reviewDecision && reviewDecision !== "approved" && `${REVIEWS[reviewDecision].value}.`,
    behindBy !== undefined && "The branch is behind its base.",
  ].filter((point) => point !== false && point !== undefined && point !== "") as string[];
}

function Metadata({ detail }: { readonly detail: PullRequestDetail }) {
  const { checks, reviewDecision, behindBy } = detail;
  const state = PULL_REQUEST_STATES[detail.state];
  const isOpen = detail.state === "open" || detail.state === "draft";
  return (
    <Detail.Metadata>
      <Detail.Metadata.Label
        title="Status"
        text={{ value: state.title, color: state.color }}
        icon={{ source: state.icon, tintColor: state.color }}
      />
      <Detail.Metadata.Label title="Repository" text={`${detail.ref.repository} #${detail.ref.number}`} />
      {detail.author && <Detail.Metadata.Label title="Author" text={detail.author} />}
      <Detail.Metadata.Label title="Branch" text={`${detail.headBranch} → ${detail.baseBranch}`} />
      <Detail.Metadata.Label
        title="Changes"
        text={`+${detail.additions} −${detail.deletions} in ${detail.changedFiles} ${detail.changedFiles === 1 ? "file" : "files"}`}
      />
      {isOpen && reviewDecision && <Detail.Metadata.Label title="Review" text={REVIEWS[reviewDecision]} />}
      {isOpen && detail.hasConflicts && (
        <Detail.Metadata.Label title="Conflicts" text={{ value: `With ${detail.baseBranch}`, color: Color.Red }} />
      )}
      {isOpen && behindBy !== undefined && (
        <Detail.Metadata.Label
          title="Behind"
          text={{ value: behindBy > 0 ? commits(behindBy) : detail.baseBranch, color: Color.Orange }}
        />
      )}
      {isOpen && (detail.isAutoMerging || detail.isQueued) && (
        <Detail.Metadata.Label title="Auto-Merge" text={detail.isQueued ? "In the merge queue" : "On"} />
      )}
      {isOpen && detail.stack !== "none" && (
        <Detail.Metadata.Label
          title="Stack"
          text={detail.stack === "member" ? "Merge it in T3 Code" : "Could not check, so no merge here"}
        />
      )}
      <Detail.Metadata.Separator />
      {checks.length === 0 && <Detail.Metadata.Label title="Checks" text="None reported" />}
      {checks.slice(0, MAX_CHECKS).map(({ name, status, isRequired }, index) => (
        <Detail.Metadata.Label
          key={index}
          title={name}
          text={`${CHECKS[status].title}${isRequired ? " · required" : ""}`}
          icon={CHECKS[status].icon}
        />
      ))}
      {checks.length > MAX_CHECKS && (
        <Detail.Metadata.Label title="More Checks" text={String(checks.length - MAX_CHECKS)} />
      )}
    </Detail.Metadata>
  );
}

/** Text from the host, which anyone can write. Without the notes that Markdown hides. */
function textOf(text: string, maxLength: number): string {
  const visible = text
    .replace(/\r\n/g, "\n")
    .replace(/^<!--[\s\S]*?-->[ \t]*$/gm, "")
    .trim();
  const isCut = visible.length > maxLength;
  const shown = formatted(visibleText(isCut ? visible.slice(0, maxLength) : visible));
  return isCut ? `${shown}\n\n*The rest is in the browser.*` : shown;
}

function describe({ body }: PullRequestDetail, loaded: PullRequestComments | undefined, error: string | undefined) {
  const { timestampFormat } = getPreferenceValues<Preferences>();
  const headingOf = ({ author, sentAt, verdict, place }: PullRequestComment) =>
    [author, verdict && VERDICTS[verdict], place, sentAt && timeText(sentAt, timestampFormat)]
      .filter(Boolean)
      .map((part) => plain(String(part)))
      .join(" · ");
  const comments = loaded?.comments ?? [];
  const isCut = loaded?.isCut || comments.length > MAX_COMMENTS;
  return [
    textOf(body, MAX_TEXT_LENGTH) || "*No description*",
    (comments.length > 0 || error) && "---\n\n## Comments",
    error && `**Could not load the comments.** ${plain(visibleText(error))}`,
    ...comments
      .slice(0, MAX_COMMENTS)
      .map((comment) => `### ${headingOf(comment)}\n\n${textOf(comment.text, MAX_COMMENT_LENGTH)}`),
    isCut && "*More comments are in the browser.*",
  ]
    .filter(Boolean)
    .join("\n\n");
}
