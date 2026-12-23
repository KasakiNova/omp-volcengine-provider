import { expect, test } from "bun:test";
import type { PlanProvider } from "./ark";
import { fetchPaygoModels, fetchPlanModels, planModels } from "./models";

const personal = "volcengine-agent-plan";
const enterprise = "volcengine-agent-plan-team";
const coding = "volcengine-coding-plan";
const credentials = { accessKeyId: "example-id", secretAccessKey: "example-secret" };
const caps = {
	InputModalities: ["text", "image", "video"], OutputModalities: ["text"],
	ContextWindow: 1048576, MaxInputTokens: 131072, MaxCompletionTokens: 131072,
	Effort: { SupportedLevels: ["low", "max", "high"], DefaultLevel: "max" },
};

function discover(rows: unknown[], provider: PlanProvider = personal) {
	return fetchPlanModels(provider, credentials, undefined, async () => Response.json({ Result: { Datas: rows } }));
}

test("each plan queries only its signed list, including enterprise without a seat", async () => {
	for (const [id, action, params] of [
		[personal, "ListArkAgentPlanModel", { Edition: "personal" }],
		[enterprise, "ListArkAgentPlanModel", { Edition: "enterprise" }],
		[coding, "ListArkCodingPlanModel", {}],
	] as const) {
		const requests: Request[] = [];
		const catalog = await fetchPlanModels(id, credentials, undefined, async (url, init) => {
			requests.push(new Request(url, init));
			return Response.json({ Result: { Datas: [{ ModelID: "glm-5.4" }] } });
		});
		expect(requests).toHaveLength(1);
		const request = requests[0]!;
		expect(request.url).toBe(`https://ark.cn-beijing.volcengineapi.com/?Action=${action}&Version=2024-01-01`);
		expect(request.method).toBe("POST");
		expect(request.redirect).toBe("error");
		expect(request.headers.get("Authorization")).toStartWith("HMAC-SHA256 Credential=example-id/");
		expect(await request.json()).toEqual(params);
		expect(catalog?.map(m => m.id)).toEqual(["ark-code-latest", "glm-5.4"]);
	}
});

test("use input-safe windows, distinct output caps, supported media and ordered thinking controls", async () => {
	const catalog = await discover([
		{ ModelID: "glm-5.4", ModelCapability: caps },
		{ ModelID: "kimi-k3.1-pro", ModelCapability: { ...caps, MaxInputTokens: 1048576, MaxCompletionTokens: 1048576 } },
		{ ModelID: "deepseek-v4-pro", ModelCapability: {
			...caps, InputModalities: ["text"], MaxInputTokens: 393216, MaxCompletionTokens: 393216,
			Effort: { SupportedLevels: ["none", "low", "high", "max", "minimal"], DefaultLevel: "high" },
		} },
		{ ModelID: "new-model", ModelCapability: {
			...caps, InputModalities: ["audio", "image", "video", "text"], MaxCompletionTokens: 8192,
			Effort: { SupportedLevels: ["high", "none", "other"], DefaultLevel: "low" },
		} },
	]);
	expect(catalog?.[1]).toMatchObject({
		id: "glm-5.4", contextWindow: 131072, maxTokens: 131072, input: ["text", "image"],
		thinking: { efforts: ["low", "high", "max"], defaultLevel: "max" }, compat: { reasoningDisableMode: "lowest-effort" },
	});
	expect(catalog?.[1]?.maxContextWindow).toBeUndefined();
	expect(catalog?.[2]).toMatchObject({ id: "kimi-k3.1-pro", contextWindow: 1048576, maxTokens: 1048576 });
	expect(catalog?.[3]).toMatchObject({
		id: "deepseek-v4-pro", contextWindow: 393216, maxTokens: 393216, input: ["text"],
		thinking: { efforts: ["minimal", "low", "high", "max"], defaultLevel: "high" }, compat: { reasoningDisableMode: "none-effort" },
	});
	expect(catalog?.[4]).toMatchObject({ id: "new-model", input: ["text", "image", "audio"], maxTokens: 8192, thinking: { efforts: ["high"] } });
	expect(catalog?.[4]?.thinking?.defaultLevel).toBeUndefined();
});

test("ignore invalid, duplicate, retired and unsupported rows, retain Auto once and honor valid live metadata", async () => {
	const catalog = await discover([
		null, {}, { ModelID: "unknown" }, { ModelID: "bad/id", ModelCapability: caps },
		{ ModelID: "kimi-k2.7-code", ModelCapability: caps }, { ModelID: "glm-5.3", ModelCapability: caps },
		{ ModelID: "glm-5.4", ModelCapability: { ...caps, OutputModalities: ["image"] } },
		{ ModelID: "bad-tokens", ModelCapability: { ...caps, MaxInputTokens: 0 } },
		{ ModelID: "glm-5.3-flash", ModelCapability: { ...caps, MaxInputTokens: 65536 } },
		{ ModelID: "glm-5.3-flash" }, { ModelID: "ark-code-latest" }, { ModelID: "ark-code-latest" },
	]);
	expect(catalog?.map(m => m.id)).toEqual(["ark-code-latest", "glm-5.3-flash"]);
	expect(catalog?.[1]?.contextWindow).toBe(65536);
	expect(await discover([])).toBeNull();
	expect(await discover([{ ModelID: "unknown" }])).toBeNull();
});

test("ID-only lists use metadata only for this plan's known models", async () => {
	for (const provider of [personal, enterprise, coding] as const) {
		const ids = ["kimi-k2.8-preview", "kimi-k2-8-preview", "minimax-m4"];
		const live = await discover(ids.map(ModelID => ({ ModelID })), provider);
		const expected = ["ark-code-latest", provider === personal ? ids[0] : ids[1]];
		if (provider !== coding) expected.push("minimax-m4");
		expect(live?.map(m => m.id)).toEqual(expected);
		expect(live?.[1]).toMatchObject({ contextWindow: 131072, maxTokens: 131072, thinking: { defaultLevel: "max" } });
		expect(planModels(provider).filter(m => ids.includes(m.id)).map(m => m.id)).toEqual(expected.slice(1));
	}
});

test("static and ID-only models use the correct runners for each plan", async () => {
	const seeds = ["doubao-seedream-5.0-pro", "doubao-seedream-5.0-flash", "doubao-seedream-5.5"];
	const embed = "doubao-embedding-vision";
	for (const provider of [personal, enterprise, coding] as const) {
		const live = await discover([...seeds, embed].map(ModelID => ({ ModelID })), provider);
		for (const rows of [planModels(provider), live!]) {
			const images = rows.filter(m => m.kind === "image");
			expect(images.map(m => m.id)).toEqual(provider === coding ? [] : seeds);
			for (const image of images) expect(image).toMatchObject({ api: "openai-images", input: ["text", "image"] });
			expect(rows.find(m => m.id === embed)).toMatchObject({
				kind: "embedding", api: "openai-embeddings", input: ["text"], contextWindow: 131072,
			});
		}
	}
});

test("honor live runner capabilities without text output budgets or routing mismatched IDs to chat", async () => {
	const rows = [
		{ ModelID: "doubao-seedream-5.0-flash", ModelCapability: { InputModalities: ["image", "text"], OutputModalities: ["image"] } },
		{ ModelID: "doubao-seedream-5.5", ModelCapability: caps },
		{ ModelID: "other-image", ModelCapability: { OutputModalities: ["image"] } },
		{ ModelID: "doubao-embedding-vision", ModelCapability: {
			InputModalities: ["text", "image", "video"], OutputModalities: ["embedding"], ContextWindow: 65536,
		} },
	];
	for (const provider of [personal, enterprise, coding] as const) {
		const live = await discover(rows, provider);
		expect(live?.map(m => m.id)).toEqual(provider === coding
			? ["ark-code-latest", "doubao-embedding-vision"]
			: ["ark-code-latest", "doubao-seedream-5.0-flash", "doubao-embedding-vision"]);
		expect(live?.at(-1)).toMatchObject({ input: ["text"], api: "openai-embeddings", contextWindow: 65536 });
		if (provider !== coding) expect(live?.[1]).toMatchObject({ kind: "image", api: "openai-images" });
	}
	expect(await discover([{ ModelID: "doubao-embedding-vision", ModelCapability: caps }])).toBeNull();
});

test("skip unsigned and aborted calls; oversized, failed and interrupted requests yield no catalog", async () => {
	let calls = 0;
	const failure = async () => { calls++; throw new Error(credentials.secretAccessKey); };
	for (const key of ["accessKeyId", "secretAccessKey"]) {
		expect(await fetchPlanModels(personal, { ...credentials, [key]: " " }, undefined, failure)).toBeNull();
	}
	expect(await fetchPlanModels(coding, credentials, AbortSignal.abort(), failure)).toBeNull();
	expect(calls).toBe(0);
	expect(await fetchPlanModels(coding, credentials, undefined, failure)).toBeNull();
	expect(calls).toBe(1);
	const controller = new AbortController();
	const data = { Result: { Datas: [{ ModelID: "glm-5.4" }] } };
	expect(await fetchPlanModels(coding, credentials, controller.signal, async () => {
		controller.abort();
		return Response.json(data);
	})).toBeNull();
	expect(await fetchPlanModels(coding, credentials, undefined, async () =>
		Response.json({ ...data, padding: "x".repeat(1024 * 1024) }))).toBeNull();
});

const paygoRow = {
	id: "doubao-seed-2-2-turbo-261215", name: "doubao-seed-2-2-turbo", object: "model", domain: "VLM", status: "Published",
	api_supported: { "chat/completions": true, files: true, messages: true, responses: true, tokenization: true },
	modalities: { input_modalities: ["text", "image", "video", "audio"], output_modalities: ["text"] },
	token_limits: { context_window: 1048576, max_input_token_length: 1048576, max_output_token_length: 262144 },
	context_window: 1048576, max_output_tokens: 262144,
	effort: { supported_levels: ["low", "high", "max", "none"], default_level: "high" },
};

test("paygo uses only the ordinary Bearer endpoint, preserving model version, capabilities and limits", async () => {
	const requests: Request[] = [];
	const catalog = await fetchPaygoModels("example", undefined, async (url, init) => {
		requests.push(new Request(url, init));
		return Response.json({ object: "list", data: [paygoRow, {
			...paygoRow, id: "second", status: "Retiring",
			token_limits: { context_window: 131072, max_input_token_length: 114688, max_output_token_length: 16384 },
			modalities: { ...paygoRow.modalities, input_modalities: ["text", "audio"] },
			effort: undefined,
		}, {
			...paygoRow, id: "third", status: undefined, domain: "LLM", token_limits: undefined,
			context_window: 65536, max_output_tokens: 8192,
		}] });
	});
	expect(requests).toHaveLength(1);
	const request = requests[0]!;
	expect(request.url).toBe("https://ark.cn-beijing.volces.com/api/v3/models");
	expect(request.method).toBe("GET");
	expect(request.redirect).toBe("error");
	expect(request.headers.get("Authorization")).toBe("Bearer example");
	expect(catalog?.map(m => m.id)).toEqual([paygoRow.id, "second", "third"]);
	expect(catalog?.[0]).toMatchObject({
		api: "openai-responses", input: ["text", "image", "audio"], preferWebsockets: false, contextWindow: 1048576, maxTokens: 262144,
		thinking: { efforts: ["low", "high", "max"], defaultLevel: "high" }, compat: { reasoningDisableMode: "none-effort" },
	});
	expect(catalog?.[1]).toMatchObject({
		name: "second（即将下线）", input: ["text", "audio"], contextWindow: 114688, maxTokens: 16384,
		reasoning: false,
	});
	expect(catalog?.[2]).toMatchObject({ contextWindow: 65536, maxTokens: 8192 });
});

test("paygo skips unsupported or invalid versions and never adds plan aliases", async () => {
	const invalid = [
		{ id: "bad/id" }, { domain: "Embedding" }, { status: "Retired" }, { api_supported: undefined },
		{ api_supported: { "chat/completions": true } }, { api_supported: { responses: false } }, { api_supported: { responses: "true" } },
		{ modalities: { input_modalities: ["text"], output_modalities: ["image"] } },
		{ token_limits: { ...paygoRow.token_limits, max_input_token_length: 0 } },
	].map((fields, i) => ({ ...paygoRow, id: `invalid-${i}`, ...fields }));
	const data = [...invalid, null, paygoRow, paygoRow];
	const models = await fetchPaygoModels("test", undefined, async () => Response.json({ data }));
	expect(models?.map(m => m.id)).toEqual([paygoRow.id]);
	expect(await fetchPaygoModels("test", undefined, async () => Response.json({ data: invalid }))).toBeNull();
});

test("paygo never sends missing credentials and does not expose provider failures", async () => {
	let calls = 0;
	const failure = async () => { calls++; throw new Error("sensitive transport detail"); };
	expect(await fetchPaygoModels(" ", undefined, failure)).toBeNull();
	expect(await fetchPaygoModels("test", AbortSignal.abort(), failure)).toBeNull();
	expect(calls).toBe(0);
	expect(await fetchPaygoModels("test", undefined, failure)).toBeNull();
	expect(calls).toBe(1);
	expect(await fetchPaygoModels("test", undefined, async () => new Response("test", { status: 401 }))).toBeNull();
	expect(await fetchPaygoModels("test", undefined, async () => new Response("<not JSON>"))).toBeNull();
	const data = [paygoRow];
	expect(await fetchPaygoModels("test", undefined, async () =>
		Response.json({ data, padding: "x".repeat(1024 * 1024) }))).toBeNull();
	const controller = new AbortController();
	expect(await fetchPaygoModels("test", controller.signal, async () => {
		controller.abort();
		return Response.json({ data });
	})).toBeNull();
});
