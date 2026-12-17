import type { Metadata } from "next";
import { ComparisonPage } from "@/components/ComparisonPage";
import { COMPETITORS, comparisonMetadata } from "@/lib/compare";

const competitor = COMPETITORS.emdash;

export const metadata: Metadata = comparisonMetadata(competitor);

export default function CompareEmdashPage() {
  return <ComparisonPage competitor={competitor} />;
}
