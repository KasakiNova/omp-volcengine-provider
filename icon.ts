import { dirname, resolve } from "node:path";
import { PROVIDER_ICON_SIDE, providerIconPng } from "@oh-my-pi/pi-coding-agent/config/provider-icons";
import { replaceFileAtomically } from "@oh-my-pi/pi-coding-agent/utils/atomic-file";
import { readBoundedBody } from "@oh-my-pi/pi-utils";

const iconUrl = "https://portal.volccdn.com/obj/volcfe/misc/favicon.png";
const maxBytes = 256 * 1024;

// Bound the decoded dimensions before passing remote bytes to the image decoder.
function validPngHeader(bytes: Uint8Array, cached: boolean) {
	if (bytes.length < 33) return false;
	const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (png.getBigUint64(0) !== 0x89504e470d0a1a0an || png.getUint32(8) !== 13 || png.getUint32(12) !== 0x49484452) return false;
	const width = png.getUint32(16);
	const height = png.getUint32(20);
	if (cached) return width === PROVIDER_ICON_SIDE && height === PROVIDER_ICON_SIDE;
	return width > 0 && height > 0 && width <= 1024 && height <= 1024;
}

export async function ensureProviderIcon(modelsConfigPath: string, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const path = resolve(dirname(modelsConfigPath), "provider-icons", "volcengine-ark.png");
	const cached = Bun.file(path);
	if (await cached.exists() && cached.size <= maxBytes && validPngHeader(await cached.slice(0, 33).bytes(), true)) return path;

	const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
	const response = await fetch(iconUrl, { credentials: "omit", redirect: "error", signal: timeout });
	if (!response.ok) {
		void response.body?.cancel();
		throw new Error(`Volcengine icon: HTTP ${response.status}`);
	}
	const body = await readBoundedBody(response, maxBytes, { signal: timeout });
	if (!body || body.truncated || !validPngHeader(body.bytes, false)) throw new Error("Invalid Volcengine icon");
	const png = await providerIconPng(body.bytes);
	signal.throwIfAborted();
	const temp = `${path}.${crypto.randomUUID()}.tmp`;
	try {
		await Bun.write(temp, png);
		signal.throwIfAborted();
		await replaceFileAtomically(temp, path);
	} catch (error) {
		await Bun.file(temp).delete().catch(() => {});
		throw error;
	}
	return path;
}
