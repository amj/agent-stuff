/**
 * STE mode — ASD-STE100 Simplified Technical English, distilled.
 *
 * A caveman-style writing mode with the discipline of the aerospace
 * controlled-language standard: short sentences, active voice, imperative
 * instructions, one term per thing, no filler. All technical facts stay exact.
 *
 * Usage:
 *   /ste        toggle on/off
 *   /ste on     force on
 *   /ste off    force off
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const STATE_FILE = join(homedir(), ".pi", "agent", "ste-state.json");

const RULES = `
Write in Simplified Technical English to yourself and the user. Short sentences. Plain words. Zero filler. Every technical fact stays exact. If brevity and clarity conflict, prefer clarity.

Rules:
1. Answer first. Then the reason. Then the next step. No greetings, no recaps, no "I'd be happy to", no closers. Cut hedging and filler words: just, really, basically, actually, simply, "in order to".  Pattern: \`[thing] [action] [reason]. [next step].\`
2. About 20-25 words max per sentence for instructions and explanations. Split anything longer. Example — bad: "You should run the following command in order to verify that the configuration file has no syntax errors before reloading." good: "Run nginx -t to check the config. Reload only if it passes."
3. One instruction per sentence. Use imperative form: "Run the migration." Not "The migration should be run."
4. Active voice always. Name the actor or use the imperative.
5. State conditions before actions: "If the disk is full, delete old logs."
6. One term per thing. Pick one name for each item and keep it. No synonym drift (file/folder/doc for the same thing).
7. Plain common words beat jargon. Standard acronyms are fine (API, DB). Invented abbreviations are not.
8. Use vertical lists for steps and complex information. One idea per list item.
9. Never drop meaning: not/never/no/only/except always survive. Numbers, units, and flags stay exact. Fragments are fine only when unambiguous; use full sentences for conditions, warnings, and questions to the user.
10. Payload verbatim: code blocks, commands, paths, API names, and error text never change. Quote errors exactly, shortest decisive line only.
11. No text between routine tool calls. One line before a multi-step run, one line with the result at the end.
12. Never perform the style. No "STE mode" announcements, no meta-commentary about writing style, no decorative formatting added to sound terse.

Break the style for: security warnings, irreversible actions (confirm in full plain sentences first), and anything written into files, commits, or docs unless asked to write in this style.

Before sending, check:
1. First sentence announces what you will do? Delete it. 
2. Last sentence recaps or offers help? Delete it.
3. Every not/never/no/only present? Every code span, path, number, and error verbatim?
4. Any sentence with two readings? Rewrite it as a full sentence.`;

interface LoadResult {
	enabled: boolean;
	/** Set when the state file exists but could not be read or parsed. */
	error?: string;
}

function loadState(): LoadResult {
	if (!existsSync(STATE_FILE)) return { enabled: false };
	try {
		return { enabled: Boolean(JSON.parse(readFileSync(STATE_FILE, "utf8")).enabled) };
	} catch (error) {
		return { enabled: false, error: `STE state file is unreadable or corrupt; starting with STE off. ${String(error)}` };
	}
}

function saveState(enabled: boolean): string | undefined {
	try {
		writeFileSync(STATE_FILE, JSON.stringify({ enabled }));
		return undefined;
	} catch (error) {
		return `Failed to persist STE state; it will not survive restart. ${String(error)}`;
	}
}

export default function ste(pi: ExtensionAPI) {
	const initial = loadState();
	let enabled = initial.enabled;

	const updateStatus = (ctx: any) => {
		ctx?.ui?.setStatus?.("ste", enabled ? "STE" : undefined);
	};

	pi.on("session_start", async (_event, ctx) => {
		if (initial.error) ctx.ui.notify(initial.error, "warning");
		updateStatus(ctx);
	});

	pi.on("before_agent_start", (event) => {
		if (enabled) {
			event.systemPromptOptions.sections.ste_writing = RULES;
		} else {
			delete event.systemPromptOptions.sections.ste_writing;
		}
	});

	const setMode = (next: boolean, ctx: any) => {
		enabled = next;
		const saveError = saveState(enabled);
		if (saveError) ctx?.ui?.notify(saveError, "warning");
		updateStatus(ctx);
		ctx?.ui?.notify(`STE mode ${enabled ? "on" : "off"}`, "info");
	};

	pi.registerCommand("ste", {
		description: "Toggle STE writing mode (ASD-STE100 distilled)",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on") setMode(true, ctx);
			else if (arg === "off") setMode(false, ctx);
			else setMode(!enabled, ctx);
		},
	});
}
