/**
 * image-convert extension
 *
 * Some OpenAI-compatible servers (notably LM Studio) reject image data URLs
 * whose format they cannot decode, returning a misleading 400:
 *   "'url' field must be a base64 encoded image."
 *
 * This extension intercepts every outgoing conversation (`context` event),
 * finds image blocks in formats that commonly fail (webp, bmp, gif), and
 * converts them to PNG on the fly before they are sent to the model. The
 * session transcript keeps the original bytes; only the request is rewritten.
 *
 * Conversions are cached by content hash so repeated requests don't re-encode.
 * Requires `sips` (macOS, preinstalled) or ImageMagick (`magick`/`convert`).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);

// Formats that LM Studio and similar servers commonly fail on.
// PNG and JPEG are passed through untouched.
const NEEDS_CONVERSION: Record<string, string> = {
	"image/webp": "webp",
	"image/bmp": "bmp",
	"image/gif": "gif",
	"image/tiff": "tiff",
};

interface ImageBlock {
	type: string;
	mimeType?: string;
	data?: string;
}

/** key: "<mime>:<sha256 of data>" -> base64 PNG, or "" when conversion failed */
const cache = new Map<string, string>();

let tempDirPromise: Promise<string> | undefined;

async function tempDir(): Promise<string> {
	if (!tempDirPromise) {
		tempDirPromise = (async () => {
			const dir = path.join(tmpdir(), `pi-image-convert-${process.pid}`);
			await mkdir(dir, { recursive: true });
			return dir;
		})();
	}
	return tempDirPromise;
}

/** Convert raw image bytes to PNG. Tries sips (macOS), then ImageMagick. */
async function convertToPng(input: Buffer, sourceExt: string): Promise<Buffer | undefined> {
	const dir = await tempDir();
	const hash = createHash("sha256").update(input).digest("hex").slice(0, 16);
	const inFile = path.join(dir, `${hash}.${sourceExt}`);
	const outFile = path.join(dir, `${hash}.png`);

	try {
		await writeFile(inFile, input);

		const attempts: Array<[string, string[]]> = [
			["sips", ["-s", "format", "png", inFile, "--out", outFile]],
			["magick", [inFile, outFile]],
			["convert", [inFile, outFile]],
		];

		for (const [cmd, args] of attempts) {
			try {
				await execFileAsync(cmd, args, { timeout: 30_000 });
				return await readFile(outFile);
			} catch {
				// try the next converter
			}
		}
		return undefined;
	} finally {
		void rm(inFile, { force: true }).catch(() => {});
		void rm(outFile, { force: true }).catch(() => {});
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		const dir = await tempDir().catch(() => undefined);
		if (!dir) return;
		// One-time sanity check that a converter exists.
		const probe = Buffer.from(
			"R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", // 1x1 gif
			"base64",
		);
		const ok = await convertToPng(probe, "gif");
		if (!ok) {
			ctx.ui.notify(
				"image-convert: no image converter found (need sips or ImageMagick); webp/bmp/gif images may fail on the provider",
				"warning",
			);
		} else if (dir) {
			void rm(dir, { recursive: true, force: true }).catch(() => {});
			tempDirPromise = undefined; // will be recreated lazily
		}
	});

	pi.on("context", async (event) => {
		let changed = false;

		for (const message of event.messages) {
			if (!message || typeof message !== "object") continue;
			const content = (message as { content?: unknown }).content;
			if (typeof content === "string" || !Array.isArray(content)) continue;

			for (const block of content as ImageBlock[]) {
				if (block?.type !== "image" || typeof block.data !== "string") continue;
				const sourceExt = block.mimeType ? NEEDS_CONVERSION[block.mimeType] : undefined;
				if (!sourceExt) continue; // png/jpeg/unknown: leave alone

				const key = `${block.mimeType}:${createHash("sha256").update(block.data).digest("hex")}`;
				let cached = cache.get(key);
				if (cached === undefined) {
					cached = (await convertToPng(Buffer.from(block.data, "base64"), sourceExt))?.toString("base64") ?? "";
					cache.set(key, cached);
				}

				if (cached) {
					block.mimeType = "image/png";
					block.data = cached;
					changed = true;
				}
			}
		}

		if (changed) return { messages: event.messages };
	});
}