import { Action, ActionPanel, Alert, confirmAlert, Form, Icon, Keyboard, showToast, Toast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useState } from "react";
import { savePairing } from "./connection";
import { pair, PAIR_COMMAND, parsePairingInput, T3Error, transportOf, type Pairing } from "./t3";

interface Props {
  readonly origin?: string;
  readonly onPaired: (pairing: Pairing) => void;
}

export function PairForm({ origin, onPaired }: Props) {
  const [isLoading, setIsLoading] = useState(false);

  async function connect({ address, code }: { address: string; code: string }) {
    if (isLoading) return;
    setIsLoading(true);
    try {
      const target = parsePairingInput(address, code);
      if (transportOf(target.origin) === "private-plain") {
        const isAccepted = await confirmAlert({
          title: "Connect without encryption?",
          message: `${new URL(target.origin).host} uses plain HTTP. Unless the network encrypts traffic itself, as Tailscale does, others on it could read your threads and take over this connection.`,
          primaryAction: { title: "Connect", style: Alert.ActionStyle.Destructive },
        });
        if (!isAccepted) return;
      }
      await showToast({ style: Toast.Style.Animated, title: "Connecting…" });
      const pairing = await pair(target);
      await savePairing(pairing);
      await showToast({ style: Toast.Style.Success, title: `Connected to ${pairing.serverName}` });
      onPaired(pairing);
    } catch (error) {
      // Only this module's own messages are known to be free of secrets.
      const message = error instanceof T3Error ? error.message : "Something unexpected went wrong. Try again.";
      await showFailureToast(message, { title: "Could not connect" });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Form
      navigationTitle="Connect to Server"
      isLoading={isLoading}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Connect" icon={Icon.Link} onSubmit={connect} />
          <Action.CopyToClipboard
            title="Copy Pairing Command"
            content={PAIR_COMMAND}
            shortcut={Keyboard.Shortcut.Common.Copy}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title="Connect to Server"
        text="Run this command where your T3 Code server runs, then enter what it prints. The code works once, for 5 minutes. Press ⌘⇧C to copy the command."
      />
      {/* A description cannot be selected. A field with a fixed value can be, but not edited. */}
      <Form.TextField id="command" title="Command" value={PAIR_COMMAND} onChange={() => {}} />
      <Form.TextField
        id="address"
        autoFocus
        title="Address or Link"
        placeholder="t3.example.com or the pairing link"
        info="In a container or behind a proxy, the printed link can name an internal address. Then enter the address you open T3 Code with, and the token as the code."
        defaultValue={origin}
      />
      <Form.PasswordField id="code" title="Pairing Code" info="Leave this empty if you entered a pairing link." />
      <Form.Description text="This lets Raycast read your threads and answer approvals as you. You can revoke it in T3 Code under Settings, Sharing & access." />
    </Form>
  );
}
