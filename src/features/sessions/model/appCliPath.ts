import { invoke } from "@tauri-apps/api/core";

let cached: Promise<string> | undefined;

/** The running app's executable, as the CLI the agent calls. */
export function appCliPath(): Promise<string> {
  cached ??= invoke<string>("app_cli_path").catch((error: unknown) => {
    cached = undefined;
    throw error;
  });
  return cached;
}
