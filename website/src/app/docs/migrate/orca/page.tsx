import type { Metadata } from "next";
import { MigrationGuide } from "@/components/MigrationGuide";
import { migrationMetadata } from "@/lib/migrationGuides";

export const metadata: Metadata = migrationMetadata("orca");

export default function OrcaMigrationPage() {
  return <MigrationGuide slug="orca" />;
}
