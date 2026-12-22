import { LocalStorage } from "@raycast/api";
import { useEffect, useState } from "react";
import { removeDrafts } from "./drafts";
import { decodePairing, T3Client, type Pairing } from "./t3";

// Each pairing has its own entry, so that more servers can follow. One is active for now.
const ACTIVE_KEY = "active-environment";
const pairingKey = (environmentId: string) => `pairing:${environmentId}`;

export async function loadPairing(): Promise<Pairing | undefined> {
  const environmentId = await LocalStorage.getItem<string>(ACTIVE_KEY);
  const stored = environmentId && (await LocalStorage.getItem<string>(pairingKey(environmentId)));
  if (!stored) return undefined;
  try {
    return decodePairing(JSON.parse(stored));
  } catch {
    return undefined;
  }
}

export async function savePairing(pairing: Pairing) {
  const previous = await LocalStorage.getItem<string>(ACTIVE_KEY);
  await LocalStorage.setItem(pairingKey(pairing.environmentId), JSON.stringify(pairing));
  await LocalStorage.setItem(ACTIVE_KEY, pairing.environmentId);
  // A replaced server can no longer be reached from the extension, so its secret must not stay behind.
  if (previous && previous !== pairing.environmentId) {
    await LocalStorage.removeItem(pairingKey(previous));
    await removeDrafts(previous);
  }
}

export async function removePairing({ environmentId }: Pairing) {
  await LocalStorage.removeItem(pairingKey(environmentId));
  await LocalStorage.removeItem(ACTIVE_KEY);
  await removeDrafts(environmentId);
}

/** Stores a renewed token, unless the server was disconnected or paired again in the meantime. */
async function updatePairing(pairing: Pairing) {
  const current = await loadPairing();
  if (current?.environmentId !== pairing.environmentId || current.key.d !== pairing.key.d) return;
  await LocalStorage.setItem(pairingKey(pairing.environmentId), JSON.stringify(pairing));
}

/** A client that stays connected while the view is open. */
export function useClient(pairing: Pairing, attempt: number): T3Client | undefined {
  const [client, setClient] = useState<T3Client>();
  useEffect(() => {
    const next = new T3Client({ pairing, onPairing: updatePairing });
    setClient(next);
    next.start();
    return () => next.stop();
  }, [pairing, attempt]);
  return client;
}
