import type { Metadata } from "next";
import { MigrationGuide } from "@/components/MigrationGuide";
import { migrationMetadata } from "@/lib/migrationGuides";

export const metadata: Metadata = migrationMetadata("paseo");

export default function PaseoMigrationPage() {
  return <MigrationGuide slug="paseo" />;
}
