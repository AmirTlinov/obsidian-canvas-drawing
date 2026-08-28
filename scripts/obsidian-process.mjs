import { execFileSync } from "node:child_process";

export function isObsidianRunning() {
  try {
    execFileSync("/usr/bin/pgrep", ["-x", "Obsidian"], {
      stdio: "ignore"
    });
    return true;
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      "status" in error &&
      error.status === 1
    ) {
      return false;
    }
    throw error;
  }
}
