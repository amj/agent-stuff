/**
 * fish-user-bash extension
 *
 * Runs user-run `!command` / `!!command` shell commands through non-interactive
 * fish (`fish -c`) instead of pi's default bash. Non-interactive fish still
 * loads config.fish, custom functions, and universal variables (set -U), so the
 * environment setup works; prompt frameworks typically guard themselves with
 * `status is-interactive` and stay quiet in this context.
 *
 * The LLM's `bash` tool is intentionally left untouched — only user-run
 * commands are affected.
 *
 * Usage:
 *   pi -e ./fish-user-bash.ts
 */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";

function findFish(): string | null {
	const candidates = [
		"/opt/homebrew/bin/fish",
		"/usr/local/bin/fish",
		"/usr/bin/fish",
		"/bin/fish",
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	try {
		const result = spawnSync("which", ["fish"], { encoding: "utf-8", timeout: 5000 });
		const found = result.stdout?.trim();
		if (result.status === 0 && found) return found;
	} catch {
		// Ignore and fall through to null.
	}
	return null;
}

/**
 * pi's local backend spawns `[shellPath, "-c", command]` with no way to pick a
 * different interpreter. A tiny shim redirects it into fish while we
 * still reuse pi's streaming, timeouts, and process-tree termination via
 * createLocalBashOperations().
 */
function createFishShim(fishPath: string): string | null {
	try {
		// Private temp dir: a fixed path in shared tmpdir could be pre-created or symlinked.
		const shimDir = mkdtempSync(join(tmpdir(), "pi-fish-"));
		const shimPath = join(shimDir, "sh.sh");
		writeFileSync(shimPath, `#!/bin/sh\nexec "${fishPath}" -c "$2"\n`, { mode: 0o755 });
		chmodSync(shimPath, 0o755);
		return shimPath;
	} catch (error) {
		console.error("fish-user-bash: failed to create shell shim:", error);
		return null;
	}
}

export default function (pi: ExtensionAPI) {
	if (process.platform === "win32") return;

	let operations: ReturnType<typeof createLocalBashOperations> | undefined;
	let initialized = false;

	pi.on("user_bash", () => {
		if (!initialized) {
			initialized = true;
			const fishPath = findFish();
			if (fishPath) {
				const shimPath = createFishShim(fishPath);
				if (shimPath) operations = createLocalBashOperations({ shellPath: shimPath });
			}
			if (!operations) console.error("fish-user-bash: fish not found, falling back to default shell");
		}
		// Returning undefined lets pi fall back to its default local execution.
		return operations ? { operations } : undefined;
	});
}