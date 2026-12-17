import type { Metadata } from "next";
import { MigrationGuide } from "@/components/MigrationGuide";
import { migrationMetadata } from "@/lib/migrationGuides";

export const metadata: Metadata = migrationMetadata("conductor");

export default function ConductorMigrationPage() {
  return <MigrationGuide slug="conductor" />;
}
