import type { Metadata } from "next";
import { ComparisonPage } from "@/components/ComparisonPage";
import { COMPETITORS, comparisonMetadata } from "@/lib/compare";

const competitor = COMPETITORS.orca;

export const metadata: Metadata = comparisonMetadata(competitor);

export default function CompareOrcaPage() {
  return <ComparisonPage competitor={competitor} />;
}
