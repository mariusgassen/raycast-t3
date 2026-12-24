import {
  Action,
  ActionPanel,
  Alert,
  Color,
  confirmAlert,
  getPreferenceValues,
  Icon,
  Keyboard,
  List,
  openExtensionPreferences,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast, usePromise } from "@raycast/utils";
import { useState, useSyncExternalStore } from "react";
import { loadPairing, removePairing, useClient } from "./connection";
import { NewThreadForm } from "./launch-form";
import { PairForm } from "./pair";
import { pullRequestBadge, STATUS_TAGS } from "./status";
import { rowsInSections, type Pairing, type T3Client, type ThreadRow, type ThreadSection } from "./t3";
import {
  OpenActions,
  PullRequestAction,
  RequestActions,
  SettingsAction,
  SettleAction,
  StopAction,
} from "./thread-actions";
import { timeText } from "./text";

const SECTIONS: readonly { id: ThreadSection; title: string }[] = [
  { id: "needs-you", title: "Needs You" },
  { id: "pinned", title: "Pinned" },
  { id: "active", title: "Active" },
  { id: "working", title: "Working" },
  { id: "snoozed", title: "Snoozed" },
  { id: "settled", title: "Settled" },
];

export default function Command() {
  const { data: pairing, isLoading, error, revalidate, mutate } = usePromise(loadPairing);
  const [isChanging, setIsChanging] = useState(false);
  const [attempt, setAttempt] = useState(0);

  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not read the saved connection" description={error.message} />
      </List>
    );
  }
  if (isLoading && !pairing) return <List isLoading />;
  if (!pairing || isChanging) {
    return (
      <PairForm
        address={getPreferenceValues<Preferences>().server || pairing?.origin || ""}
        onPaired={() => {
          setIsChanging(false);
          revalidate();
        }}
      />
    );
  }

  async function disconnect(current: Pairing) {
    const isConfirmed = await confirmAlert({
      title: `Disconnect from ${current.serverName}?`,
      message: "This deletes the access saved on this Mac. To revoke it, use Settings, Sharing & access in T3 Code.",
      primaryAction: { title: "Disconnect", style: Alert.ActionStyle.Destructive },
    });
    if (!isConfirmed) return;
    try {
      await mutate(removePairing(current));
      await showToast({ style: Toast.Style.Success, title: "Disconnected" });
    } catch (cause) {
      await showFailureToast(cause, { title: "Could not disconnect" });
    }
  }

  return (
    <Connected
      pairing={pairing}
      attempt={attempt}
      onRetry={() => setAttempt(attempt + 1)}
      onChangeServer={() => setIsChanging(true)}
      onDisconnect={() => disconnect(pairing)}
    />
  );
}

interface ConnectionProps {
  readonly pairing: Pairing;
  readonly onRetry: () => void;
  readonly onChangeServer: () => void;
  readonly onDisconnect: () => void;
}

function Connected({ attempt, ...props }: ConnectionProps & { attempt: number }) {
  const client = useClient(props.pairing, attempt);
  return client ? <ThreadList client={client} {...props} /> : <List isLoading />;
}

function ThreadList({
  client,
  pairing,
  onRetry,
  onChangeServer,
  onDisconnect,
}: ConnectionProps & { client: T3Client }) {
  const {
    phase,
    rows: allRows,
    hasLoaded,
    hasOlderSettled,
    error,
  } = useSyncExternalStore(client.subscribe, client.getState);
  const { showWorking, showSnoozed, showSettled } = getPreferenceValues<Preferences>();
  const rows = rowsInSections(allRows, { working: showWorking, snoozed: showSnoozed, settled: showSettled });
  const isReconnecting = phase === "reconnecting";
  const hasRowsAboveActive = rows.some(({ section }) => section === "needs-you" || section === "pinned");
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  async function loadOlder() {
    if (isLoadingOlder) return;
    setIsLoadingOlder(true);
    try {
      await client.loadOlderSettled();
    } catch (cause) {
      await showFailureToast(cause, { title: "Could not load older threads" });
    } finally {
      setIsLoadingOlder(false);
    }
  }

  const serverActions = (
    <ActionPanel.Section title={pairing.serverName}>
      {phase === "live" && (
        <Action.Push
          title="New Thread"
          icon={Icon.Plus}
          shortcut={Keyboard.Shortcut.Common.New}
          target={<NewThreadForm client={client} pairing={pairing} />}
        />
      )}
      {phase !== "live" && <Action title="Retry Now" icon={Icon.ArrowClockwise} onAction={onRetry} />}
      <Action title="Change Server" icon={Icon.Link} onAction={onChangeServer} />
      <Action title="Open Settings" icon={Icon.Gear} onAction={openExtensionPreferences} />
      <Action title="Disconnect" icon={Icon.Eject} style={Action.Style.Destructive} onAction={onDisconnect} />
    </ActionPanel.Section>
  );

  // Without a working connection the old rows would only mislead, unless it is about to come back.
  if (error && (phase === "stopped" || !hasLoaded)) {
    const needsPairing = error.code === "unauthorized" || error.code === "wrong-server";
    return (
      <List isLoading={isReconnecting} navigationTitle="Threads">
        <List.EmptyView
          icon={Icon.Warning}
          title={isReconnecting ? `Trying to reach ${pairing.serverName}` : `Not connected to ${pairing.serverName}`}
          description={error.message}
          actions={
            <ActionPanel>
              {needsPairing && <Action title="Pair Again" icon={Icon.Link} onAction={onChangeServer} />}
              {serverActions}
            </ActionPanel>
          }
        />
      </List>
    );
  }

  return (
    <List
      isLoading={phase !== "live" || isLoadingOlder}
      navigationTitle={isReconnecting ? "Threads (reconnecting…)" : "Threads"}
      searchBarPlaceholder={isReconnecting ? "Connection lost. This list may be out of date." : "Search threads"}
    >
      {hasLoaded && (
        <List.EmptyView
          icon={Icon.CheckCircle}
          title="No active threads"
          actions={<ActionPanel>{serverActions}</ActionPanel>}
        />
      )}
      {/* As in T3, active threads have no title when they come first. */}
      {SECTIONS.map(({ id, title }) => (
        <List.Section key={id} title={id === "active" && !hasRowsAboveActive ? undefined : title}>
          {rows
            .filter(({ section }) => section === id)
            .map((row) => (
              <ThreadItem key={row.id} row={row} client={client} pairing={pairing} serverActions={serverActions} />
            ))}
          {id === "settled" && showSettled && hasOlderSettled && (
            <List.Item
              id="load-older"
              title="Load Older Threads"
              icon={Icon.ArrowDown}
              actions={
                <ActionPanel>
                  <Action title="Load Older Threads" icon={Icon.ArrowDown} onAction={loadOlder} />
                  {serverActions}
                </ActionPanel>
              }
            />
          )}
        </List.Section>
      ))}
    </List>
  );
}

interface ThreadItemProps {
  readonly row: ThreadRow;
  readonly client: T3Client;
  readonly pairing: Pairing;
  readonly serverActions: React.ReactNode;
}

function ThreadItem({ row, client, pairing, serverActions }: ThreadItemProps) {
  const tag = STATUS_TAGS[row.status];
  return (
    <List.Item
      id={row.id}
      title={row.title}
      subtitle={`${row.project} · ${pairing.serverName}`}
      keywords={[
        row.project,
        pairing.serverName,
        row.model ?? "",
        ...row.pullRequests.map(({ number }) => `#${number}`),
      ]}
      icon={{ source: Icon.Dot, tintColor: tag?.color ?? Color.SecondaryText }}
      accessories={[
        ...pullRequestBadge(row.pullRequests),
        ...(row.model
          ? [
              {
                icon: Icon.ComputerChip,
                text: row.model,
                tooltip: row.reasoning ? `Model · Reasoning: ${row.reasoning}` : "Model",
              },
            ]
          : []),
        ...(tag ? [{ tag }] : []),
        ...(row.snoozedUntil
          ? [
              {
                icon: Icon.Clock,
                text: `until ${timeText(row.snoozedUntil, getPreferenceValues<Preferences>().timestampFormat)}`,
              },
            ]
          : row.activeAt
            ? [{ date: new Date(row.activeAt) }]
            : []),
      ]}
      actions={
        <ActionPanel>
          <RequestActions client={client} row={row} pairing={pairing} />
          <OpenActions client={client} row={row} pairing={pairing} />
          <PullRequestAction client={client} row={row} pairing={pairing} />
          <SettingsAction client={client} row={row} pairing={pairing} />
          <StopAction client={client} row={row} pairing={pairing} />
          <SettleAction client={client} row={row} pairing={pairing} />
          {serverActions}
        </ActionPanel>
      }
    />
  );
}
