import { open } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { findDesktopApp } from "./t3-app";

export default async function Command() {
  try {
    const app = await findDesktopApp();
    if (!app) throw new Error("Install the desktop app from t3.codes, then try again.");
    await open(app.path);
  } catch (error) {
    await showFailureToast(error, { title: "Could not open T3 Code" });
  }
}
