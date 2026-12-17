import type { Metadata } from "next";
import { ComparisonPage } from "@/components/ComparisonPage";
import { COMPETITORS, comparisonMetadata } from "@/lib/compare";

const competitor = COMPETITORS.paseo;

export const metadata: Metadata = comparisonMetadata(competitor);

export default function ComparePaseoPage() {
  return <ComparisonPage competitor={competitor} />;
}
