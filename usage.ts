import type { UsageFetchContext, UsageReport } from "@oh-my-pi/pi-ai";
import { isRow, type PlanCredentials, type PlanProvider, queryArk, type Row, sha256 } from "./ark";

function decimal(value: unknown): number | undefined {
	if (typeof value === "string" && value.length <= 48 && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

// Preserve fractional AFP as supplied, including when the operands nearly cancel.
function remainingAFP(quota: string, used: string): string {
	const [q = "", qf = ""] = quota.split(".");
	const [u = "", uf = ""] = used.split(".");
	const places = Math.max(qf.length, uf.length);
	const diff = BigInt(q + qf.padEnd(places, "0")) - BigInt(u + uf.padEnd(places, "0"));
	if (diff <= 0n) return "0";
	if (!places) return String(diff);
	const digits = String(diff).padStart(places + 1, "0");
	return `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, "");
}

function tierOf(row: Row, coding: boolean) {
	const options = coding ? ["Lite", "Pro"] : ["Small", "Medium", "Large", "Max"];
	for (const value of [row.PlanType, row.Tier]) {
		if (typeof value !== "string") continue;
		const tier = value.trim().toLowerCase();
		const label = options.find(option => option.toLowerCase() === tier);
		if (label) return label;
	}
	return undefined;
}

const windows = [
	{ id: "5h", label: "5 hours", durationMs: 18_000_000, field: "AFPFiveHour", level: "session" },
	{ id: "7d", label: "7 days", durationMs: 604_800_000, field: "AFPWeekly", level: "weekly" },
	{ id: "monthly", label: "Monthly", durationMs: undefined, field: "AFPMonthly", level: "monthly" },
];

export async function fetchPlanUsage(
	provider: PlanProvider,
	credentials: PlanCredentials,
	ctx: Pick<UsageFetchContext, "fetch">,
	signal?: AbortSignal,
): Promise<UsageReport | null> {
	const coding = provider === "volcengine-coding-plan";
	const team = provider === "volcengine-agent-plan-team";
	const seat = team ? credentials.seatId?.trim() : undefined;
	if (team && !seat) return null;

	const action = coding ? "GetCodingPlanUsage" : team ? "GetSeatAFPUsage" : "GetAFPUsage";
	const result = await queryArk(action, seat ? { SeatIDs: [seat] } : {}, credentials, ctx.fetch, signal);
	if (!result) return null;
	let usage = result;
	if (team) {
		if (!Array.isArray(result.SeatAFPUsages)) return null;
		const match: unknown = result.SeatAFPUsages.find((item: unknown) => isRow(item) && item.SeatID === seat);
		if (!isRow(match)) return null;
		usage = match;
	}
	const levels: unknown[] = Array.isArray(usage.QuotaUsage) ? usage.QuotaUsage : [];
	const accountId = sha256(`${provider}:${seat ?? credentials.accessKeyId}`).slice(0, 16);
	const account = `${team ? "Seat" : "Account"} ${accountId.slice(0, 8)}`;
	const limits: UsageReport["limits"] = [];
	for (const { id, label, durationMs, field, level } of windows) {
		const row = coding ? levels.find(item => {
			if (!isRow(item) || typeof item.Level !== "string") return false;
			const key = item.Level.trim().toLowerCase();
			return key === level || (id === "5h" && key === "5h");
		}) : usage[field];
		if (!isRow(row)) continue;
		const limit = coding ? 100 : decimal(row.Quota);
		const used = decimal(coding ? row.Percent : row.Used);
		if (!limit || used === undefined || (coding && used > 100)) continue;
		const reset = decimal(coding ? row.ResetTimestamp : row.ResetTime);
		const ms = reset && reset * (coding ? 1000 : 1);
		const resetsAt = ms && Number.isSafeInteger(ms) && ms <= 8.64e15 ? ms : undefined;
		const usedFraction = Math.min(1, used / limit);
		const remaining = !coding && typeof row.Quota === "string" && typeof row.Used === "string"
			? Number(remainingAFP(row.Quota, row.Used)) : Math.max(0, limit - used);
		limits.push({
			id, label, scope: { provider, accountId, windowId: id },
			window: { id, label, durationMs, resetsAt },
			amount: { unit: coding ? "percent" : "credits", used, limit, remaining, usedFraction, remainingFraction: 1 - usedFraction },
			status: usedFraction >= 1 ? "exhausted" : "ok",
		});
	}
	if (!limits.length) return null;
	let planType = tierOf(usage, coding);
	if (!planType && !team) {
		const plan = await queryArk("GetPersonalPlan", { Plan: coding ? "CodingPlan" : "AgentPlan" }, credentials, ctx.fetch, signal);
		if (plan && plan.Status !== "Expired") planType = tierOf(plan, coding);
	}
	if (signal?.aborted) return null;
	const name = coding ? "Coding Plan" : team ? "Agent Plan Team" : "Agent Plan";
	const subscriptionPlan = planType ? `${name} ${planType}` : name;
	return {
		provider, fetchedAt: Date.now(), limits,
		metadata: { accountId, planType, subscriptionPlan },
		notes: [`${account} · ${subscriptionPlan}`],
	};
}
