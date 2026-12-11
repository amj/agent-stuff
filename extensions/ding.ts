/**
 * pi-ding
 *
 * Play a sound (or terminal bell) when pi finishes a prompt.
 *
 * Configuration is stored in pi settings files (project overrides global):
 *   - Global:  ~/.pi/agent/settings.json
 *   - Project: <project>/.pi/settings.json
 *
 * Add a `ding` object to either settings file:
 *
 * {
 *   "ding": {
 *     "enabled": true,
 *     "player": "mpv",
 *     "args": ["--no-video", "--really-quiet"],
 *     "path": "~/sounds/done.mkv"
 *   }
 * }
 *
 * To pick a random sound from a list on each ding, use `paths` (it can be
 * combined with `path`; entries are deduplicated):
 *
 * {
 *   "ding": {
 *     "paths": ["~/sounds/done-1.mp3", "~/sounds/done-2.wav"]
 *   }
 * }
 *
 * Notes:
 * - `args` is optional.
 * - If `player` is omitted, the extension will try common players automatically.
 * - With multiple sounds, one is chosen at random; `noRepeat` (default true)
 *   avoids playing the same sound twice in a row.
 * - If no configured sound exists on disk, it falls back to the terminal bell.
 * - Supported formats depend on the chosen player.
 *
 * CLI overrides (optional):
 *   --no-ding
 *   --ding-player <player>
 *   --ding-path <path>
 *   --ding-paths <json-array>
 *   --ding-args <json-array>
 *
 * Commands:
 *   /ding                 Toggle enabled (writes to project settings by default)
 *   /ding on|off           Set enabled (writes to project settings by default)
 *   /ding test             Play now
 *   /ding info             Show config/debug info
 *   /ding edit [project|global]   Edit ding config JSON in editor
 *   /ding reload           Reload settings from disk
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

type DingConfig = {
	enabled?: boolean;
	player?: string;
	args?: string[];
	path?: string;
	paths?: string[];
	noRepeat?: boolean;
};

type ConfigSource = "project" | "global" | "default";

const SETTINGS_KEY = "ding";

const DEFAULT_CONFIG: Required<Pick<DingConfig, "enabled">> = {
	enabled: true,
};

function terminalBell() {
	process.stdout.write("\x07");
}

function trySpawnDetached(command: string, args: string[], onError: () => void) {
	try {
		const child = spawn(command, args, {
			detached: true,
			stdio: "ignore",
		});
		child.on("error", onError);
		child.unref();
	} catch {
		onError();
	}
}

function expandTilde(p: string): string {
	if (p.startsWith("~/") && process.env.HOME) return path.join(process.env.HOME, p.slice(2));
	return p;
}

function resolveMaybeRelative(ctx: ExtensionContext, p: string): string {
	const expanded = expandTilde(p.trim());
	return path.isAbsolute(expanded) ? expanded : path.join(ctx.cwd, expanded);
}

function isStringArray(v: unknown): v is string[] {
	return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Resolve and deduplicate all configured sounds (paths + path). */
function resolveSoundList(ctx: ExtensionContext, cfg: DingConfig): string[] {
	const raw = [
		...(isStringArray(cfg.paths) ? cfg.paths : []),
		...(typeof cfg.path === "string" && cfg.path.trim().length > 0 ? [cfg.path] : []),
	];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const entry of raw) {
		const resolved = resolveMaybeRelative(ctx, entry);
		if (!seen.has(resolved)) {
			seen.add(resolved);
			out.push(resolved);
		}
	}
	return out;
}

function sanitizeConfig(input: unknown): DingConfig {
	if (!input || typeof input !== "object") return { ...DEFAULT_CONFIG };
	const o = input as any;
	const paths = isStringArray(o.paths) ? o.paths.map((s) => s.trim()).filter(Boolean) : undefined;
	return {
		...DEFAULT_CONFIG,
		...(typeof o.enabled === "boolean" ? { enabled: o.enabled } : {}),
		...(typeof o.player === "string" ? { player: o.player } : {}),
		...(isStringArray(o.args) ? { args: o.args } : {}),
		...(typeof o.path === "string" ? { path: o.path } : {}),
		...(paths && paths.length > 0 ? { paths } : {}),
		...(typeof o.noRepeat === "boolean" ? { noRepeat: o.noRepeat } : {}),
	};
}

function mergeConfig(base: DingConfig, override: DingConfig): DingConfig {
	// shallow merge is enough for this shape; arrays should override.
	return {
		...base,
		...Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)),
	};
}

function readJsonFile(filePath: string): { ok: true; data: any } | { ok: false; error: string } {
	try {
		if (!fs.existsSync(filePath)) return { ok: true, data: {} };
		const raw = fs.readFileSync(filePath, "utf8");
		return { ok: true, data: JSON.parse(raw) };
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return { ok: false, error: msg };
	}
}

function writeJsonFile(filePath: string, data: any) {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function getProjectSettingsPath(ctx: ExtensionContext): string {
	// pi config dir is .pi by default
	return path.join(ctx.cwd, ".pi", "settings.json");
}

function getGlobalSettingsPath(): string {
	return path.join(getAgentDir(), "settings.json");
}

function extractDingConfigFromSettings(settings: any): DingConfig {
	if (!settings || typeof settings !== "object" || !(SETTINGS_KEY in settings)) return {};
	return sanitizeConfig(settings[SETTINGS_KEY]);
}

function findInPath(cmd: string): string | undefined {
	const PATH = process.env.PATH || "";
	for (const p of PATH.split(path.delimiter)) {
		if (!p) continue;
		const full = path.join(p, cmd);
		try {
			fs.accessSync(full, fs.constants.X_OK);
			return full;
		} catch {
			// ignore
		}
	}
	return undefined;
}

function playAuto(filePath: string) {
	if (!fs.existsSync(filePath)) {
		terminalBell();
		return;
	}

	const candidates: Array<{ cmd: string; args: string[] }> = [
		{ cmd: "mpv", args: ["--no-video", "--really-quiet", filePath] },
		{ cmd: "ffplay", args: ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath] },
		{ cmd: "paplay", args: [filePath] },
		{ cmd: "afplay", args: [filePath] },
		{ cmd: "aplay", args: [filePath] },
	];

	const runAt = (i: number) => {
		if (i >= candidates.length) {
			terminalBell();
			return;
		}
		const { cmd, args } = candidates[i];
		trySpawnDetached(cmd, args, () => runAt(i + 1));
	};

	runAt(0);
}

export default function (pi: ExtensionAPI) {
	// Per-run overrides. The point of settings-based config is that most users will not need these.
	pi.registerFlag("ding", {
		description: "Enable pi-ding (disable with --no-ding)",
		type: "boolean",
		default: true,
	});
	pi.registerFlag("ding-player", { description: "Override player executable", type: "string" });
	pi.registerFlag("ding-path", {
		description: "Override sound file path (replaces configured sounds)",
		type: "string",
	});
	pi.registerFlag("ding-paths", {
		description: 'Override sound list as JSON array, e.g. --ding-paths \'["./a.mp3","./b.wav"]\'',
		type: "string",
	});
	pi.registerFlag("ding-args", {
		description: "Override args as JSON array string, e.g. --ding-args '[\"--no-video\"]'",
		type: "string",
	});

	let globalPath: string | undefined;
	let projectPath: string | undefined;
	let loadedFrom: ConfigSource = "default";
	let lastLoadError: string | undefined;
	let config: DingConfig = { ...DEFAULT_CONFIG };
	let globalConfig: DingConfig = {};
	let projectConfig: DingConfig = {};

	function parseArgsFlag(): string[] | undefined {
		const raw = pi.getFlag("ding-args");
		if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
		try {
			const parsed = JSON.parse(raw);
			return isStringArray(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}

	function parsePathsFlag(): string[] | undefined {
		const raw = pi.getFlag("ding-paths");
		if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
		try {
			const parsed = JSON.parse(raw);
			return isStringArray(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}

	function loadSettings(ctx: ExtensionContext) {
		lastLoadError = undefined;
		globalPath = getGlobalSettingsPath();
		projectPath = getProjectSettingsPath(ctx);

		const g = readJsonFile(globalPath);
		const p = readJsonFile(projectPath);

		if (!g.ok) lastLoadError = `Invalid JSON in ${globalPath}: ${g.error}`;
		if (!p.ok) lastLoadError = lastLoadError ?? `Invalid JSON in ${projectPath}: ${p.error}`;

		const globalCfg = g.ok ? extractDingConfigFromSettings(g.data) : { ...DEFAULT_CONFIG };
		const projectCfg = p.ok ? extractDingConfigFromSettings(p.data) : {};
		globalConfig = globalCfg;
		projectConfig = projectCfg;

		config = mergeConfig(globalCfg, projectCfg);

		// Determine source used (best-effort)
		const projectHasKey = p.ok && p.data && typeof p.data === "object" && SETTINGS_KEY in p.data;
		const globalHasKey = g.ok && g.data && typeof g.data === "object" && SETTINGS_KEY in g.data;
		loadedFrom = projectHasKey ? "project" : globalHasKey ? "global" : "default";
	}

	function getEffectiveConfig(): DingConfig {
		const cfg: DingConfig = { ...config };
		const player = pi.getFlag("ding-player");
		if (typeof player === "string" && player.trim().length > 0) cfg.player = player;
		const p = pi.getFlag("ding-path");
		const paths = parsePathsFlag();
		if ((typeof p === "string" && p.trim().length > 0) || paths !== undefined) {
			// CLI sound override(s) replace the configured sounds entirely.
			cfg.path = typeof p === "string" && p.trim().length > 0 ? p : undefined;
			cfg.paths = paths ?? undefined;
		}
		const args = parseArgsFlag();
		if (args) cfg.args = args;
		return cfg;
	}

	function isEnabled(cfg: DingConfig): boolean {
		const runFlag = pi.getFlag("ding");
		const runEnabled = typeof runFlag === "boolean" ? runFlag : true;
		const cfgEnabled = cfg.enabled ?? true;
		return runEnabled && cfgEnabled;
	}

	let lastPlayedSound: string | undefined;

	function pickSound(existing: string[], noRepeat: boolean): string {
		let pool = existing;
		if (noRepeat && existing.length > 1) {
			const fresh = existing.filter((s) => s !== lastPlayedSound);
			if (fresh.length > 0) pool = fresh;
		}
		lastPlayedSound = pool[Math.floor(Math.random() * pool.length)];
		return lastPlayedSound;
	}

	function play(ctx: ExtensionContext, options?: { force?: boolean }): string | undefined {
		const cfg = getEffectiveConfig();
		if (!options?.force && !isEnabled(cfg)) return undefined;

		const sounds = resolveSoundList(ctx, cfg);
		const existing = sounds.filter((s) => fs.existsSync(s));
		if (existing.length === 0) {
			terminalBell();
			return undefined;
		}

		const filePath = pickSound(existing, cfg.noRepeat ?? true);

		const player = typeof cfg.player === "string" ? cfg.player.trim() : "";
		const args = isStringArray(cfg.args) ? cfg.args : [];

		if (player.length > 0) {
			trySpawnDetached(player, [...args, filePath], () => terminalBell());
			return filePath;
		}

		playAuto(filePath);
		return filePath;
	}

	function updateSettingsDing(ctx: ExtensionContext, target: "project" | "global", newDing: DingConfig) {
		const settingsPath = target === "project" ? getProjectSettingsPath(ctx) : getGlobalSettingsPath();
		const current = readJsonFile(settingsPath);
		if (!current.ok) {
			throw new Error(`Can't write ${settingsPath}: invalid JSON (${current.error})`);
		}
		const root = current.data && typeof current.data === "object" ? current.data : {};
		root[SETTINGS_KEY] = sanitizeConfig(newDing);
		writeJsonFile(settingsPath, root);
		// Reload to sync in-memory
		loadSettings(ctx);
	}

	function defaultWriteTarget(): "project" | "global" {
		// Prefer project so teams can commit `.pi/settings.json`.
		return "project";
	}

	pi.on("session_start", async (_event, ctx) => {
		loadSettings(ctx);
		if (ctx.hasUI && lastLoadError) ctx.ui.notify(lastLoadError, "warning");
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		play(ctx);
	});

	pi.registerCommand("ding", {
		description: "Configure and test pi-ding (usage: /ding [on|off|test|info|edit|reload])",
		handler: async (args, ctx) => {
			const tokens = (args || "").trim().split(/\s+/).filter(Boolean);
			const sub = (tokens[0] || "").toLowerCase();

			if (sub === "test") {
				const played = play(ctx, { force: true });
				ctx.ui.notify(
					played ? `Played sound: ${played}` : "Rang terminal bell (no valid sounds configured)",
					"info",
				);
				return;
			}

			if (sub === "reload") {
				loadSettings(ctx);
				ctx.ui.notify("Reloaded ding settings", "info");
				if (lastLoadError) ctx.ui.notify(lastLoadError, "warning");
				return;
			}

			if (sub === "edit") {
				const scope = (tokens[1] || "").toLowerCase();
				const target: "project" | "global" = scope === "global" ? "global" : "project";

				const rootPath = target === "project" ? getProjectSettingsPath(ctx) : getGlobalSettingsPath();
				const current = readJsonFile(rootPath);
				if (!current.ok) {
					ctx.ui.notify(`Invalid JSON in ${rootPath}: ${current.error}`, "error");
					return;
				}

				const existingRoot =
					current.data && typeof current.data === "object" ? (current.data as any) : {};
				const existingDing = sanitizeConfig(existingRoot[SETTINGS_KEY]);

				const prefill = JSON.stringify(existingDing, null, 2) + "\n";
				const edited = await ctx.ui.editor(`Edit ding config (${target})`, prefill);
				if (edited === undefined) return;

				try {
					const parsed = JSON.parse(edited);
					updateSettingsDing(ctx, target, sanitizeConfig(parsed));
					ctx.ui.notify(`Saved ding config to ${rootPath}`, "info");
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					ctx.ui.notify(`Invalid JSON: ${msg}`, "error");
				}
				return;
			}

			if (sub === "info") {
				const effective = getEffectiveConfig();
				const sounds = resolveSoundList(ctx, effective);
				const players = ["mpv", "ffplay", "paplay", "afplay", "aplay"].map((c) => {
					const found = findInPath(c);
					return `${c}: ${found ?? "not found"}`;
				});

				const soundLines =
					sounds.length > 0
						? sounds.map((s) => `  ${fs.existsSync(s) ? "[ok]     " : "[missing]"} ${s}`)
						: ["  (none configured — will use the terminal bell)"];

				const lines = [
					`loadedFrom: ${loadedFrom}`,
					`projectSettings: ${projectPath ?? "(unknown)"}`,
					`globalSettings: ${globalPath ?? "(unknown)"}`,
					lastLoadError ? `loadError: ${lastLoadError}` : undefined,
					"",
					`effective.enabled: ${isEnabled(effective)}`,
					`effective.player: ${effective.player ?? "(auto)"}`,
					`effective.args: ${isStringArray(effective.args) ? JSON.stringify(effective.args) : "(none)"}`,
					`effective.noRepeat: ${effective.noRepeat ?? true}`,
					`sounds (${sounds.length}):`,
					...soundLines,
					"",
					"Players in PATH:",
					...players,
				].filter((l): l is string => typeof l === "string");

				ctx.ui.notify(lines.join("\n"), "info");
				return;
			}

			// Default: toggle enabled, persist
			const target = defaultWriteTarget();
			const current = config.enabled ?? true;
			let next: boolean;
			if (sub === "on") next = true;
			else if (sub === "off") next = false;
			else next = !current;

			try {
				const base = target === "project" ? projectConfig : globalConfig;
				updateSettingsDing(ctx, target, mergeConfig(base, { enabled: next }));
				ctx.ui.notify(`Ding ${next ? "enabled" : "disabled"} (saved to ${target})`, "info");
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				ctx.ui.notify(msg, "error");
			}
		},
	});
}
