import { Action, getApplications, open, Keyboard } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";

const T3_CODE_BUNDLE_ID = "com.t3tools.t3code";

export const findDesktopApp = async () =>
  (await getApplications()).find(({ bundleId }) => bundleId === T3_CODE_BUNDLE_ID);

/** Opens a thread in the desktop app if it is installed, otherwise in T3's hosted app. */
export function OpenThreadActions({ environmentId, threadId }: { environmentId: string; threadId: string }) {
  const path = `threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  const webUrl = `https://app.t3.codes/${path}`;

  async function openThread() {
    try {
      const app = await findDesktopApp();
      await (app ? open(`t3code://${path}`, app) : open(webUrl));
    } catch (error) {
      await showFailureToast(error, { title: "Could not open the thread" });
    }
  }

  return (
    <>
      <Action title="Open in T3 Code" icon="icon.png" onAction={openThread} />
      <Action.OpenInBrowser title="Open in Browser" url={webUrl} shortcut={Keyboard.Shortcut.Common.Open} />
    </>
  );
}
