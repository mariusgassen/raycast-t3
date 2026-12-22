import { getApplications, open } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";

const T3_CODE_BUNDLE_ID = "com.t3tools.t3code";

export default async function Command() {
  try {
    const app = (await getApplications()).find(({ bundleId }) => bundleId === T3_CODE_BUNDLE_ID);
    if (!app) throw new Error("Install the desktop app from t3.codes, then try again.");
    await open(app.path);
  } catch (error) {
    await showFailureToast(error, { title: "Could not open T3 Code" });
  }
}
