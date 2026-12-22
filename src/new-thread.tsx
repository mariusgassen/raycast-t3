import { Detail, getPreferenceValues, Icon, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { loadPairing, useClient } from "./connection";
import { NewThreadForm } from "./launch-form";
import { PairForm } from "./pair";
import type { Pairing } from "./t3";

export default function Command() {
  const { data: pairing, isLoading, error, revalidate } = usePromise(loadPairing);
  if (error) {
    return (
      <List>
        <List.EmptyView icon={Icon.Warning} title="Could not read the saved connection" description={error.message} />
      </List>
    );
  }
  if (isLoading && !pairing) return <Detail isLoading />;
  if (!pairing) return <PairForm address={getPreferenceValues<Preferences>().server || ""} onPaired={revalidate} />;
  return <Connected pairing={pairing} />;
}

function Connected({ pairing }: { pairing: Pairing }) {
  const client = useClient(pairing, 0);
  return client ? <NewThreadForm client={client} pairing={pairing} /> : <Detail isLoading />;
}
