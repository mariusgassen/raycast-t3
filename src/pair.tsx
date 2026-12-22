import {
  Action,
  ActionPanel,
  Alert,
  Clipboard,
  confirmAlert,
  Form,
  Icon,
  Keyboard,
  showToast,
  Toast,
} from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { markConfiguredCodeUsed, savePairing } from "./connection";
import { pair, pairCommand, parsePairingInput, readPastedLink, T3Error, transportOf, type Pairing } from "./t3";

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

  // Raycast's own copy action would close the window, and with it this form.
  async function copy(text: string) {
    await Clipboard.copy(text);
    await showToast({ style: Toast.Style.Success, title: "Command copied", message: "Run it on your server" });
  }

  const command = pairCommand(address);
  const copyCommand = command && (
    <Action
      title="Copy Pairing Command"
      icon={Icon.Clipboard}
      shortcut={Keyboard.Shortcut.Common.Copy}
      onAction={() => copy(command)}
    />
  );
  const needsCommand = !code.trim() && !address.includes("token=");

  return (
    <Form
      navigationTitle="Connect to Server"
      isLoading={isLoading}
      actions={
        <ActionPanel>
          {needsCommand && copyCommand}
          {!needsCommand && <Action.SubmitForm title="Connect" icon={Icon.Link} onSubmit={connect} />}
          {!needsCommand && copyCommand}
        </ActionPanel>
      }
    >
      <Form.TextField
        id="address"
        autoFocus
        title="Server"
        placeholder="t3.example.com"
        info="The address you open T3 Code with. You can also paste a pairing link here."
        value={address}
        onChange={(next) => change(address, next, setAddress)}
      />
      <Form.Description
        title="Get a Code"
        text={command ? "Copy the command with ⌘⇧C and run it on your server." : "Enter your server first."}
      />
      <Form.PasswordField
        id="code"
        title="Pairing Code"
        placeholder="Paste the link or code"
        info="Lets Raycast read your threads and answer approvals as you. You can revoke it in T3 Code under Settings, Sharing & access."
        value={code}
        onChange={(next) => change(code, next, setCode)}
      />
    </Form>
  );
}
