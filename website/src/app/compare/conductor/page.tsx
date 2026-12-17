import type { Metadata } from "next";
import { ComparisonPage } from "@/components/ComparisonPage";
import { COMPETITORS, comparisonMetadata } from "@/lib/compare";

const competitor = COMPETITORS.conductor;

export const metadata: Metadata = comparisonMetadata(competitor);

export default function CompareConductorPage() {
  return <ComparisonPage competitor={competitor} />;
}
