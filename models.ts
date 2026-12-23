import type { UsageFetchContext } from "@oh-my-pi/pi-ai";
import { Effort, STANDARD_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import type { ProviderModelConfig } from "@oh-my-pi/pi-coding-agent";
import { isRow, paygoBaseUrl, type PlanCredentials, type PlanProvider, queryArk, queryPaygoModels, type Row } from "./ark";

export const paygo = {
	id: "volcengine-paygo", name: "火山方舟 · 按量付费", baseUrl: paygoBaseUrl,
} as const;

const agentUrl = "https://ark.cn-beijing.volces.com/api/plan/v3";
export const plans: { id: PlanProvider; name: string; baseUrl: string }[] = [
	{ id: "volcengine-agent-plan", name: "火山方舟 Agent Plan 个人版", baseUrl: agentUrl },
	{ id: "volcengine-agent-plan-team", name: "火山方舟 Agent Plan 企业版", baseUrl: agentUrl },
	{ id: "volcengine-coding-plan", name: "火山方舟 Coding Plan", baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3" },
];

function model(
	id: string,
	input: ProviderModelConfig["input"],
	contextWindow: number,
	maxTokens: number,
	levels?: readonly unknown[],
	defaultLevel?: unknown,
): ProviderModelConfig {
	const efforts = levels && STANDARD_EFFORTS.filter(level => levels.includes(level));
	const config: ProviderModelConfig = {
		id, name: id, input, contextWindow, maxTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		preferWebsockets: false,
		reasoning: !!efforts?.length,
	};
	if (efforts?.length) {
		config.thinking = { mode: "effort", efforts, defaultLevel: efforts.find(level => level === defaultLevel) };
		config.compat = { reasoningDisableMode: levels?.includes("none") ? "none-effort" : "lowest-effort" };
	}
	return config;
}

// The console controls this alias; it has no published capability record.
export const autoModel = model("ark-code-latest", ["text"], 131072, 65536);
const standard = [Effort.Minimal, Effort.Low, Effort.Medium, Effort.High];
const extended = [Effort.Low, Effort.High, Effort.Max];
const optional = [...extended, "none"];
const deepseek = [Effort.Minimal, ...optional];
const audio: ProviderModelConfig["input"] = ["text", "image", "audio"];
const vision: ProviderModelConfig["input"] = ["text", "image"];
export const seedreamIds = ["doubao-seedream-5.0-pro", "doubao-seedream-5.0-flash", "doubao-seedream-5.5"] as const;
const embeddingId = "doubao-embedding-vision";

// OMP requires numeric limits even for runners. Use its custom-model defaults
// for absent fields; neither transport sends a text completion budget.
const images: ProviderModelConfig[] = seedreamIds.map(id => ({
	...model(id, vision, 128000, 16384), api: "openai-images", kind: "image",
}));
const embedding: ProviderModelConfig = {
	...model(embeddingId, ["text"], 131072, 16384), api: "openai-embeddings", kind: "embedding",
};

// The conservative API-key-only set also supplies metadata for ID-only responses.
export function planModels(provider: PlanProvider): ProviderModelConfig[] {
	const kimi = provider === "volcengine-agent-plan" ? "kimi-k2.8-preview" : "kimi-k2-8-preview";
	const models = [
		autoModel,
		model("doubao-seed-evolving", audio, 262144, 262144, optional, Effort.High),
		model("doubao-seed-2.1-pro", vision, 262144, 262144, standard, Effort.High),
		model("doubao-seed-2.1-lite", audio, 262144, 262144, standard, Effort.High),
		model("doubao-seed-2.0-mini", audio, 131072, 131072, standard, Effort.Medium),
		model("kimi-k3.1-pro", vision, 1048576, 1048576, optional, Effort.Max),
		model(kimi, vision, 131072, 131072, optional, Effort.Max),
		model("deepseek-v4.1-flash-1214", vision, 393216, 393216, optional, Effort.High),
		model("deepseek-v4.1-flash-economy", vision, 393216, 393216, optional, Effort.High),
		model("deepseek-v4-flash", ["text"], 393216, 393216, deepseek, Effort.High),
		model("deepseek-v4-pro", ["text"], 393216, 393216, deepseek, Effort.High),
		model("glm-5.4", vision, 131072, 131072, extended, Effort.Max),
		model("glm-5.3-flash", vision, 131072, 131072, extended, Effort.Max),
	];
	if (provider !== "volcengine-coding-plan") {
		models.push(model("minimax-m4", vision, 262144, 262144,
			[Effort.Low, Effort.Medium, Effort.High, Effort.XHigh, Effort.Max, "none"], Effort.Max));
		models.push(...images);
	}
	models.push(embedding);
	return models;
}

function tokenLimit(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function chatInputs(inputs: readonly unknown[]): ProviderModelConfig["input"] {
	const input: ProviderModelConfig["input"] = ["text"];
	if (inputs.includes("image")) input.push("image");
	if (inputs.includes("audio")) input.push("audio");
	return input;
}

function liveModel(provider: PlanProvider, id: string, capability: Row): ProviderModelConfig | undefined {
	const { InputModalities: inputs, OutputModalities: outputs, ContextWindow, MaxInputTokens, MaxCompletionTokens } = capability;
	if (!Array.isArray(outputs)) return;
	if (inputs !== undefined && !Array.isArray(inputs)) return;
	if (inputs && !inputs.includes("text")) return;
	if (id === embeddingId) {
		if (!outputs.includes("embedding")) return;
		return tokenLimit(ContextWindow) ? { ...embedding, contextWindow: ContextWindow } : embedding;
	}
	const image = images.find(m => m.id === id);
	if (image) {
		if (provider === "volcengine-coding-plan" || !outputs.includes("image")) return;
		return inputs && !inputs.includes("image") ? { ...image, input: ["text"] } : image;
	}
	if (!inputs || !outputs.includes("text")) return;
	if (!tokenLimit(ContextWindow) || !tokenLimit(MaxInputTokens) || !tokenLimit(MaxCompletionTokens)) return;
	const effort = isRow(capability.Effort) ? capability.Effort : undefined;
	// OMP can promote maxContextWindow to a real prompt limit. Ark's total window is not one.
	return model(id, chatInputs(inputs), Math.min(MaxInputTokens, ContextWindow), Math.min(MaxCompletionTokens, ContextWindow),
		Array.isArray(effort?.SupportedLevels) ? effort.SupportedLevels : undefined, effort?.DefaultLevel);
}

export async function fetchPlanModels(
	provider: PlanProvider,
	credentials: PlanCredentials,
	signal?: AbortSignal,
	fetchImpl: UsageFetchContext["fetch"] = fetch,
): Promise<ProviderModelConfig[] | null> {
	const coding = provider === "volcengine-coding-plan";
	const result = await queryArk(
		coding ? "ListArkCodingPlanModel" : "ListArkAgentPlanModel",
		coding ? {} : { Edition: provider === "volcengine-agent-plan-team" ? "enterprise" : "personal" },
		credentials, fetchImpl, signal,
	);
	if (!Array.isArray(result?.Datas)) return null;
	const models = new Map<string, ProviderModelConfig>();
	let known: ProviderModelConfig[] | undefined;
	for (const row of result.Datas) {
		if (!isRow(row)) continue;
		const id = row.ModelID;
		if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(id) || models.has(id)) continue;
		if (id === "kimi-k2.7-code" || id === "glm-5.3") continue;
		let config: ProviderModelConfig | undefined;
		if (id === autoModel.id) config = autoModel;
		else if (row.ModelCapability === undefined) config = (known ??= planModels(provider)).find(m => m.id === id);
		else if (isRow(row.ModelCapability)) config = liveModel(provider, id, row.ModelCapability);
		if (config) models.set(id, config);
	}
	if (!models.size) return null;
	models.delete(autoModel.id);
	return [autoModel, ...models.values()];
}

function paygoModel(row: Row, id: string): ProviderModelConfig | undefined {
	if (row.domain !== "LLM" && row.domain !== "VLM") return;
	if (row.status !== undefined && row.status !== "Published" && row.status !== "Retiring") return;
	if (!isRow(row.api_supported) || row.api_supported.responses !== true) return;
	if (!isRow(row.modalities)) return;
	const { input_modalities: inputs, output_modalities: outputs } = row.modalities;
	if (!Array.isArray(inputs) || !inputs.includes("text") || !Array.isArray(outputs) || !outputs.includes("text")) return;

	const limits = isRow(row.token_limits) ? row.token_limits : undefined;
	const context = limits?.context_window ?? row.context_window;
	const input = limits?.max_input_token_length ?? context;
	const output = limits?.max_output_token_length ?? row.max_output_tokens;
	if (!tokenLimit(context) || !tokenLimit(input) || !tokenLimit(output)) return;
	const effort = isRow(row.effort) ? row.effort : undefined;
	const config = model(id, chatInputs(inputs), Math.min(input, context), Math.min(output, context),
		Array.isArray(effort?.supported_levels) ? effort.supported_levels : undefined, effort?.default_level);
	config.api = "openai-responses";
	if (row.status === "Retiring") config.name = `${id}（即将下线）`;
	return config;
}

export async function fetchPaygoModels(
	key: string,
	signal?: AbortSignal,
	fetchImpl: UsageFetchContext["fetch"] = fetch,
): Promise<ProviderModelConfig[] | null> {
	const data = await queryPaygoModels(key, fetchImpl, signal);
	if (!data || data.error || !Array.isArray(data.data)) return null;
	const models = new Map<string, ProviderModelConfig>();
	for (const row of data.data) {
		if (!isRow(row)) continue;
		const { id } = row;
		if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) || models.has(id)) continue;
		const config = paygoModel(row, id);
		if (config) models.set(id, config);
	}
	return models.size ? [...models.values()] : null;
}
