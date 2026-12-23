import { createHash, createHmac } from "node:crypto";
import type { UsageFetchContext } from "@oh-my-pi/pi-ai";
import { readBoundedBody } from "@oh-my-pi/pi-utils/bounded-json";

export type PlanProvider = "volcengine-agent-plan" | "volcengine-agent-plan-team" | "volcengine-coding-plan";
export type PlanCredentials = { accessKeyId: string; secretAccessKey: string; seatId?: string };
type Action = "GetCodingPlanUsage" | "GetAFPUsage" | "GetSeatAFPUsage" | "GetPersonalPlan"
	| "ListArkAgentPlanModel" | "ListArkCodingPlanModel";

export type Row = Record<string, unknown>;
export function isRow(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sha256(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

// Volcengine V4, restricted to POST / with two sorted, fixed-format query parameters.
function sign(host: string, query: string, body: string, credentials: PlanCredentials) {
	const timestamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
	const date = timestamp.slice(0, 8);
	const hash = sha256(body);
	const signed = "content-type;host;x-content-sha256;x-date";
	const canonical = [
		"POST", "/", query, "content-type:application/json", `host:${host}`,
		`x-content-sha256:${hash}`, `x-date:${timestamp}`, "", signed, hash,
	].join("\n");
	const scope = `${date}/cn-beijing/ark/request`;
	let key: string | Uint8Array = credentials.secretAccessKey;
	for (const part of scope.split("/")) key = createHmac("sha256", key).update(part).digest();
	const signature = createHmac("sha256", key).update(`HMAC-SHA256\n${timestamp}\n${scope}\n${sha256(canonical)}`).digest("hex");
	return {
		"Content-Type": "application/json",
		"X-Date": timestamp,
		"X-Content-Sha256": hash,
		Authorization: `HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
	};
}

export async function queryArk(
	action: Action,
	params: Row,
	credentials: PlanCredentials,
	fetchImpl: UsageFetchContext["fetch"],
	signal?: AbortSignal,
): Promise<Row | null> {
	if (signal?.aborted || !credentials.accessKeyId.trim() || !credentials.secretAccessKey.trim()) return null;
	const host = action === "GetCodingPlanUsage" ? "open.volcengineapi.com" : "ark.cn-beijing.volcengineapi.com";
	const query = `Action=${action}&Version=2024-01-01`;
	const body = JSON.stringify(params);
	const headers = sign(host, query, body, credentials);
	const data = await fetchArkJson(`https://${host}/?${query}`, { method: "POST", body, headers }, fetchImpl, signal);
	if (!data || (isRow(data.ResponseMetadata) && data.ResponseMetadata.Error)) return null;
	return isRow(data.Result) ? data.Result : null;
}

export const paygoBaseUrl = "https://ark.cn-beijing.volces.com/api/v3";

export async function queryPaygoModels(
	key: string,
	fetchImpl: UsageFetchContext["fetch"],
	signal?: AbortSignal,
): Promise<Row | null> {
	const bearer = key.trim();
	if (!bearer || signal?.aborted) return null;
	return fetchArkJson(`${paygoBaseUrl}/models`, {
		method: "GET", headers: { Authorization: `Bearer ${bearer}` },
	}, fetchImpl, signal);
}

async function fetchArkJson(
	url: string,
	request: RequestInit,
	fetchImpl: UsageFetchContext["fetch"],
	signal?: AbortSignal,
): Promise<Row | null> {
	const timeout = AbortSignal.timeout(5000);
	const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
	try {
		const response = await fetchImpl(url, {
			...request, redirect: "error", credentials: "omit", signal: deadline,
		});
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			return null;
		}
		const payload = await readBoundedBody(response, 1024 * 1024, { signal: deadline });
		if (!payload || payload.truncated || deadline.aborted) return null;
		const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload.bytes));
		return isRow(data) ? data : null;
	} catch {
		// Transport errors may contain signed requests or bearer tokens. Never forward them to the host.
		return null;
	}
}
