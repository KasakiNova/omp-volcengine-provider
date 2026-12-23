import { resolveApiKeyOnce } from "@oh-my-pi/pi-ai";
import { ProviderHttpError } from "@oh-my-pi/pi-ai/error";
import type { ProviderConfig } from "@oh-my-pi/pi-coding-agent";
import { decodeBase64ImageData, isRecord, parseImageMetadata, readBoundedBody } from "@oh-my-pi/pi-utils";
import { seedreamIds } from "./models";

const endpoint = "https://ark.cn-beijing.volces.com/api/plan/v3/images/generations";
// Seedream's 1K presets, rather than its more expensive 2K default.
const sizes: Record<string, string> = {
	"1:1": "1024x1024", "4:3": "1152x864", "3:4": "864x1152",
	"16:9": "1424x800", "9:16": "800x1424", "3:2": "1248x832", "2:3": "832x1248",
};

function imageSize(ratio?: string, size?: string): string {
	if (size !== undefined) {
		const actual = size === "1024x1024" ? "1:1" : size === "1536x1024" ? "3:2" : size === "1024x1536" ? "2:3" : null;
		if (!actual || (ratio !== undefined && ratio !== actual)) throw new Error("Seedream: unsupported size or conflicting aspect ratio");
		return size;
	}
	const aspect = ratio ?? "1:1";
	if (!Object.hasOwn(sizes, aspect)) throw new Error("Seedream: unsupported aspect ratio");
	return sizes[aspect]!;
}

async function validateImage(data: string, mimeType: string, reference: boolean) {
	const invalid = reference ? "Seedream: invalid reference image" : "Seedream: invalid PNG response";
	if (typeof data !== "string" || data.length > 40 * 1024 * 1024) throw new Error(invalid);
	const { bytes } = decodeBase64ImageData(data);
	const meta = bytes && parseImageMetadata(bytes);
	if (!bytes || !meta?.width || !meta.height || meta.mimeType !== mimeType) throw new Error(invalid);
	const { width, height } = meta;
	if (reference && (width <= 14 || height <= 14 || width > height * 16 || height > width * 16)) {
		throw new Error("Seedream: reference sides must exceed 14 px and aspect ratio must be between 1:16 and 16:1");
	}
	// A valid header alone doesn't exclude truncated or corrupted pixel data.
	try {
		await new Bun.Image(bytes, { maxPixels: reference ? 36_000_000 : 8_294_400 }).resize(1, 1).png().bytes();
	} catch {
		throw new Error(invalid);
	}
	return `${width}x${height}`;
}

export const generateSeedream: NonNullable<ProviderConfig["generateImage"]> = async (model, request, options) => {
	const { apiKey, signal } = options;
	signal?.throwIfAborted();
	if ((model.provider !== "volcengine-agent-plan" && model.provider !== "volcengine-agent-plan-team") ||
		!seedreamIds.some(id => id === model.id) || (model.requestModelId ?? model.id) !== model.id) {
		throw new Error("Seedream: unsupported provider or model");
	}
	const { prompt, inputImages = [], count = 1 } = request;
	if (!prompt.trim() || count !== 1 || inputImages.length > 10) {
		throw new Error("Seedream requires a prompt, one output and at most 10 references");
	}
	const size = imageSize(request.aspectRatio, request.imageSize);
	const refs: string[] = [];
	for (const { data, mimeType } of inputImages) {
		const mime = mimeType.toLowerCase();
		await validateImage(data, mime, true);
		signal?.throwIfAborted();
		refs.push(`data:${mime};base64,${data}`);
	}
	const key = await resolveApiKeyOnce(apiKey, signal).catch(() => undefined);
	signal?.throwIfAborted();
	if (!key?.trim()) throw new Error("Seedream: Agent Plan API key unavailable");
	let response: Response;
	try {
		response = await (options.fetch ?? fetch)(endpoint, {
			method: "POST", redirect: "error", credentials: "omit", signal,
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				model: model.id, prompt, size, output_format: "png", response_format: "b64_json",
				image: refs.length > 1 ? refs : refs[0],
			}),
		});
	} catch {
		signal?.throwIfAborted();
		throw new Error("Seedream: request failed");
	}
	if (!response.ok) {
		void response.body?.cancel().catch(() => {});
		throw new ProviderHttpError(`Seedream: HTTP ${response.status}`, response.status);
	}
	let result: unknown;
	try {
		const body = await readBoundedBody(response, 40 * 1024 * 1024, { signal });
		if (body && !body.truncated) result = JSON.parse(new TextDecoder().decode(body.bytes));
	} catch {
		signal?.throwIfAborted();
		throw new Error("Seedream: unreadable image response");
	}
	if (!isRecord(result) || result.error || !Array.isArray(result.data) || result.data.length !== 1 ||
		!isRecord(result.data[0]) || result.data[0].error || typeof result.data[0].b64_json !== "string") {
		throw new Error("Seedream: expected one inline PNG");
	}
	const data = result.data[0].b64_json;
	const actual = await validateImage(data, "image/png", false);
	signal?.throwIfAborted();
	const tokens = isRecord(result.usage) ? result.usage.output_tokens : undefined;
	const output = typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : 0;
	return {
		images: [{ data, mimeType: "image/png", size: actual }],
		usage: {
			input: 0, output, totalTokens: output, cacheRead: 0, cacheWrite: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
};
