import { Action, ActionPanel, Alert, confirmAlert, Form, Icon, Keyboard, showToast, Toast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { markConfiguredCodeUsed, savePairing } from "./connection";
import { pair, PAIR_COMMAND, parsePairingInput, readPastedLink, T3Error, transportOf, type Pairing } from "./t3";

interface Props {
  readonly address: string;
  /** From the extension settings. It is used at once. */
  readonly configuredCode?: string;
  readonly onPaired: (pairing: Pairing) => void;
}

export function PairForm({ address: initialAddress, configuredCode, onPaired }: Props) {
  const [isLoading, setIsLoading] = useState(false);
  const [address, setAddress] = useState(initialAddress);
  const [code, setCode] = useState(configuredCode ?? "");
  const hasStarted = useRef(false);

  /** Fills in both fields when a pairing link is pasted into either. */
  function change(previous: string, next: string, setField: (value: string) => void) {
    const link = readPastedLink(previous, next);
    if (!link) return setField(next);
    setAddress(link.origin);
    setCode(link.code);
  }

  async function connect() {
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
      if (configuredCode && code === configuredCode) await markConfiguredCodeUsed(code);
      onPaired(pairing);
    } catch (error) {
      if (configuredCode && code === configuredCode && error instanceof T3Error && error.code === "code-rejected") {
        await markConfiguredCodeUsed(code);
      }
      // Only this module's own messages are known to be free of secrets.
      const message = error instanceof T3Error ? error.message : "Something unexpected went wrong. Try again.";
      await showFailureToast(message, { title: "Could not connect" });
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    if (!configuredCode || hasStarted.current) return;
    hasStarted.current = true;
    void connect();
    // Runs once, with the values the form starts with.
  }, []);

  const copyCommand = (
    <Action.CopyToClipboard
      title="Copy Pairing Command"
      content={PAIR_COMMAND}
      shortcut={Keyboard.Shortcut.Common.Copy}
    />
  );
  // Until there is a code to submit, the command is what the user needs.
  const needsCommand = !code.trim() && !address.includes("token=");

  return (
    <Form
      navigationTitle="Connect to Server"
      isLoading={isLoading}
      actions={
        <ActionPanel>
          {needsCommand && copyCommand}
          <Action.SubmitForm title="Connect" icon={Icon.Link} onSubmit={connect} />
          {!needsCommand && copyCommand}
        </ActionPanel>
      }
    >
      <Form.Description
        title="Connect to Server"
        text={`Run this command where your T3 Code server runs. Press ⌘⇧C to copy it.\n\n${PAIR_COMMAND}\n\nThen paste the link it prints. The code works once, for 5 minutes.`}
      />
      <Form.TextField
        id="address"
        autoFocus
        title="Address or Link"
        placeholder="t3.example.com or the pairing link"
        info="In a container or behind a proxy, the printed link can name an internal address. Then enter the address you open T3 Code with, and the token as the code."
        value={address}
        onChange={(next) => change(address, next, setAddress)}
      />
      <Form.PasswordField
        id="code"
        title="Pairing Code"
        info="Filled in when you paste a pairing link."
        value={code}
        onChange={(next) => change(code, next, setCode)}
      />
      <Form.Description text="This lets Raycast read your threads and answer approvals as you. You can revoke it in T3 Code under Settings, Sharing & access." />
    </Form>
  );
}
