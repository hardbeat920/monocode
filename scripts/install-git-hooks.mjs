#!/usr/bin/env node
// Runs from npm "prepare": points git at the tracked .githooks directory.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (existsSync(".git")) {
  const current = spawnSync("git", ["config", "--local", "core.hooksPath"], { encoding: "utf8" }).stdout.trim();
  if (current !== ".githooks") spawnSync("git", ["config", "--local", "core.hooksPath", ".githooks"], { stdio: "inherit" });
}
