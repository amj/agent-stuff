/**
 * Show the current user@host in pi's footer status bar.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostname, userInfo } from "node:os";

function hostLabel(): string {
	let user = process.env.USER ?? process.env.USERNAME;
	if (!user) {
		try {
			user = userInfo().username;
		} catch {
			user = undefined;
		}
	}
	const host = hostname();
	return user ? `${user}@${host}` : host;
}

export default function hostStatusExtension(pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus("host", `» ${hostLabel()}`);
	});
}