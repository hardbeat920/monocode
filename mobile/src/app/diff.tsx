import { useLocalSearchParams } from "expo-router";

import { DiffScreen } from "@/features/changes/DiffScreen";
import { shownDiffEntry } from "@/features/changes/shownDiffs";

// A changed file's diff, presented as a native modal (see the root layout).
export default function DiffRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const entry = id ? shownDiffEntry(id) : undefined;
  return <DiffScreen diffId={id} file={entry?.file} context={entry?.context} />;
}
