import { expect, test } from "bun:test";
import { ProviderHttpError } from "@oh-my-pi/pi-ai/error";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { generateSeedream } from "./images";

const personal = "volcengine-agent-plan";
const team = "volcengine-agent-plan-team";
const pro = "doubao-seedream-5.0-pro";
const prompt = "a lighthouse";
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const reference = {
	data: (await new Bun.Image(Buffer.from(pixel, "base64")).resize(32, 32).png().bytes()).toBase64(),
	mimeType: "image/png",
};
const uri = `data:image/png;base64,${reference.data}`;

function model(id = pro, provider = personal) {
	return buildModel({
		provider, id, name: id, api: "openai-images", baseUrl: "https://ignored.invalid/api/v3",
		input: ["text", "image"], contextWindow: null, maxTokens: null,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
}

function success() {
	return Response.json({ data: [{ b64_json: pixel }], usage: { output_tokens: 71, total_tokens: 71 } });
}

test("Seedream sends references as inline JSON only to Agent Plan and resolves the signed-in bearer once", async () => {
	const signal = new AbortController().signal;
	for (const [id, provider, refs] of [[pro, personal, 1], ["doubao-seedream-5.0-flash", team, 2], ["doubao-seedream-5.5", personal, 10]] as const) {
		const calls: Request[] = [];
		const resolutions: unknown[] = [];
		const result = await generateSeedream(model(id, provider), {
			prompt, count: 1, imageSize: "1536x1024", aspectRatio: "3:2", inputImages: Array(refs).fill(reference),
		}, {
			signal,
			apiKey: ctx => { resolutions.push(ctx); return { apiKey: "test-key" }; },
			fetch: async (url, init) => { calls.push(new Request(url, init)); return success(); },
		});
		expect(resolutions).toEqual([{ signal, lastChance: false, error: undefined }]);
		expect(calls).toHaveLength(1);
		const request = calls[0]!;
		expect(request.url).toBe("https://ark.cn-beijing.volces.com/api/plan/v3/images/generations");
		expect(request.method).toBe("POST");
		expect(request.headers.get("authorization")).toBe("Bearer test-key");
		expect(request.headers.get("content-type")).toBe("application/json");
		expect(request.redirect).toBe("error");
		expect(await request.json()).toEqual({
			model: id, prompt, size: "1536x1024", image: refs === 1 ? uri : Array(refs).fill(uri),
			output_format: "png", response_format: "b64_json",
		});
		expect(result.images).toEqual([{ data: pixel, size: "1x1", mimeType: "image/png" }]);
		expect(result.usage.totalTokens).toBe(71);
	}
});

test("text-only requests use 1K native sizes unless an explicit supported size is given", async () => {
	for (const [aspectRatio, size] of [[undefined, "1024x1024"], ["1:1", "1024x1024"], ["4:3", "1152x864"],
		["3:4", "864x1152"], ["16:9", "1424x800"], ["9:16", "800x1424"], ["3:2", "1248x832"], ["2:3", "832x1248"]] as const) {
		let body: unknown;
		await generateSeedream(model(), { prompt, aspectRatio }, {
			apiKey: "test", fetch: async (_, init) => { body = JSON.parse(String(init?.body)); return success(); },
		});
		expect(body).toEqual({ model: pro, prompt, size, output_format: "png", response_format: "b64_json" });
	}
});

test("invalid requests, missing credentials and cancelled resolution never start a billable request", async () => {
	let calls = 0;
	const options = { apiKey: "test", fetch: async () => { calls++; return success(); } };
	for (const invalid of [model("doubao-seedream-5-0-pro"), model(pro, "volcengine-coding-plan"), { ...model(), requestModelId: "other" }]) {
		await expect(generateSeedream(invalid, { prompt }, options)).rejects.toThrow("unsupported");
	}
	for (const extra of [
		{ count: 2 }, { imageSize: "512x512" }, { aspectRatio: "2:1" }, { imageSize: "1024x1536", aspectRatio: "1:1" },
		{ inputImages: Array(11).fill(reference) }, { inputImages: [{ ...reference, data: pixel }] },
		{ inputImages: [{ ...reference, mimeType: "image/jpeg" }] }, { inputImages: [{ ...reference, data: "https://example.invalid/" }] },
	]) {
		await expect(generateSeedream(model(), { prompt, ...extra }, options)).rejects.toThrow("Seedream");
	}
	await expect(generateSeedream(model(), { prompt }, { ...options, apiKey: () => undefined })).rejects.toThrow("API key");
	const controller = new AbortController();
	await expect(generateSeedream(model(), { prompt }, {
		...options, signal: controller.signal, apiKey: () => { controller.abort(new Error("cancelled")); return "test"; },
	})).rejects.toThrow("cancelled");
	expect(calls).toBe(0);
});

test("HTTP failures keep host fallback semantics without exposing response bodies or retrying", async () => {
	let calls = 0;
	const failure = await generateSeedream(model(), { prompt }, {
		apiKey: "test", fetch: async () => { calls++; return new Response(`${prompt} test ${pixel}`, { status: 429 }); },
	}).catch((error: unknown) => error);
	expect(failure).toBeInstanceOf(ProviderHttpError);
	expect(failure).toMatchObject({ status: 429, message: "Seedream: HTTP 429" });
	expect(calls).toBe(1);
});

test("reject URLs and corrupt or ambiguous inline images without downloads or body disclosure", async () => {
	const responses = [new Response(`not JSON ${prompt}`), Response.json({ data: [{ url: "https://example.invalid/" }] }),
		Response.json({ data: [{ b64_json: pixel.slice(0, 44) }] }), Response.json({ data: [{ b64_json: pixel }, { b64_json: pixel }] })];
	let calls = 0;
	for (const response of responses) {
		await expect(generateSeedream(model(), { prompt }, {
			apiKey: "test", fetch: async () => { calls++; return response; },
		})).rejects.toThrow(/^Seedream: (unreadable image response|expected one inline PNG|invalid PNG response)$/);
	}
	expect(calls).toBe(responses.length);
});
