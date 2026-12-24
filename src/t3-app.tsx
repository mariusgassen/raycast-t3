import { Action, getApplications, Icon, Keyboard, open } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import type { Pairing } from "./t3";

const T3_CODE_BUNDLE_ID = "com.t3tools.t3code";

export const findDesktopApp = async () =>
  (await getApplications()).find(({ bundleId }) => bundleId === T3_CODE_BUNDLE_ID);

interface Props {
  readonly pairing: Pairing;
  readonly threadId: string;
}

const pathOf = ({ pairing, threadId }: Props) =>
  `threads/${encodeURIComponent(pairing.environmentId)}/${encodeURIComponent(threadId)}`;

/** Opens a thread in the web app of the paired server, which always knows the thread. */
export function BrowserAction(props: Props) {
  return (
    <Action.OpenInBrowser
      title="Open in Browser"
      shortcut={{ modifiers: ["cmd"], key: "b" }}
      url={`${props.pairing.origin}/${pathOf(props)}`}
    />
  );
}

export function DesktopAppAction(props: Props) {
  async function openInDesktopApp() {
    try {
      const app = await findDesktopApp();
      if (!app) throw new Error("Install the desktop app from t3.codes, then try again.");
      await open(`t3code://${pathOf(props)}`, app);
    } catch (error) {
      await showFailureToast(error, { title: "Could not open the thread" });
    }
  }

  return (
    <Action
      title="Open in Desktop App"
      icon={Icon.AppWindow}
      shortcut={Keyboard.Shortcut.Common.Open}
      onAction={openInDesktopApp}
    />
  );
}

/** The desktop app comes second, because it may not be connected to this server. */
export function OpenThreadActions(props: Props) {
  return (
    <>
      <BrowserAction {...props} />
      <DesktopAppAction {...props} />
    </>
  );
}
