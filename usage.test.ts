import { expect, setSystemTime, test } from "bun:test";
import { fetchPlanUsage } from "./usage";

const personal = "volcengine-agent-plan";
const team = "volcengine-agent-plan-team";
const coding = "volcengine-coding-plan";
// Public, synthetic volc-sdk-golang vector from yetone/magpie's TestVolcSignMatchesSDK.
const credentials = { accessKeyId: "AKLTexample", secretAccessKey: "c2VjcmV0LWV4YW1wbGU=" };
const bucket = { Quota: "50.0", Used: "12.5", ResetTime: 1778806800000 };

test("Coding Plan signs the exact SDK request and converts percentage windows and epoch seconds", async () => {
	const requests: Request[] = [];
	const signal = new AbortController().signal;
	setSystemTime(new Date("2026-10-09T08:30:15Z"));
	try {
		const report = await fetchPlanUsage(coding, credentials, {
			async fetch(url, init) {
				requests.push(new Request(url, init));
				return Response.json({ Result: requests.length === 1 ? { QuotaUsage: [
					{ Level: "monthly", Percent: "100", ResetTimestamp: 0 },
					{ Level: "weekly", Percent: 0 },
					{ Level: "session", Percent: 10.5, ResetTimestamp: 1791558000 },
				] } : { PlanType: "Pro", Status: "Running" } });
			},
		}, signal);
		expect(requests).toHaveLength(2);
		const [usage, tier] = requests;
		expect(usage!.url).toBe("https://open.volcengineapi.com/?Action=GetCodingPlanUsage&Version=2024-01-01");
		expect(usage!.method).toBe("POST");
		expect(usage!.redirect).toBe("error");
		expect(await usage!.text()).toBe("{}");
		expect(usage!.headers.get("Content-Type")).toBe("application/json");
		expect(usage!.headers.get("X-Date")).toBe("20261009T083015Z");
		expect(usage!.headers.get("X-Content-Sha256")).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
		expect(usage!.headers.get("Authorization")).toBe(
			"HMAC-SHA256 Credential=AKLTexample/20261009/cn-beijing/ark/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=deb80c0cd8bd77768ca40f6d47c7204621c0994428f6ab77e23b76e15dc4c047",
		);
		expect(tier!.url).toBe("https://ark.cn-beijing.volcengineapi.com/?Action=GetPersonalPlan&Version=2024-01-01");
		expect(await tier!.json()).toEqual({ Plan: "CodingPlan" });
		expect(report?.notes?.[0]).toMatch(/^Account [a-f0-9]{8} · Coding Plan Pro$/);
		expect(report?.limits.map(limit => limit.id)).toEqual(["5h", "7d", "monthly"]);
		expect(report?.limits[0]).toMatchObject({ window: { resetsAt: 1791558000000 }, amount: { unit: "percent", remaining: 89.5, usedFraction: 0.105 } });
		expect(report?.limits[1]?.amount.used).toBe(0);
		expect(report?.limits[2]?.window?.resetsAt).toBeUndefined();
		expect(report?.limits[2]?.status).toBe("exhausted");
	} finally {
		setSystemTime();
	}
});

test("Agent Plan keeps exact AFP, ignores daily and zero quota, and discloses no identifiers", async () => {
	const urls: string[] = [];
	const ctx = { async fetch(url: string | URL | Request) {
		urls.push(String(url));
		return Response.json({ Result: {
			PlanType: "Large", AFPFiveHour: bucket, AFPDaily: bucket,
			AFPWeekly: { Quota: "2.3", Used: "2.1" }, AFPMonthly: { Quota: "0", Used: "0" },
		} });
	} };
	const report = await fetchPlanUsage(personal, credentials, ctx);
	expect(urls).toEqual(["https://ark.cn-beijing.volcengineapi.com/?Action=GetAFPUsage&Version=2024-01-01"]);
	expect(report?.metadata).toMatchObject({ planType: "Large", subscriptionPlan: "Agent Plan Large" });
	expect(report?.limits).toHaveLength(2);
	expect(report?.limits[0]).toMatchObject({ window: { resetsAt: bucket.ResetTime }, amount: { unit: "credits", remaining: 37.5, usedFraction: 0.25 } });
	expect(report?.notes?.[0]).toMatch(/^Account [a-f0-9]{8} · Agent Plan Large$/);
	expect(report?.limits[1]?.amount.remaining).toBe(0.2);
	expect(report?.limits.flatMap(limit => limit.notes ?? [])).toEqual([]);
	const second = await fetchPlanUsage(personal, { ...credentials, accessKeyId: "another" }, ctx);
	expect(report?.metadata?.accountId).not.toBe(second?.metadata?.accountId);
	for (const value of Object.values(credentials)) expect(JSON.stringify(report)).not.toContain(value);
});

test("Team only requests and reports the selected seat; identity follows the seat", async () => {
	const requests: Request[] = [];
	const ctx = { async fetch(url: string | URL | Request, init?: RequestInit) {
		requests.push(new Request(url, init));
		return Response.json({ Result: { SeatAFPUsages: [
			{ SeatID: "other", AFPWeekly: bucket },
			{ SeatID: "selected", Tier: "max", AFPMonthly: bucket },
		] } });
	} };
	expect(await fetchPlanUsage(team, credentials, ctx)).toBeNull();
	expect(requests).toHaveLength(0);
	const auth = { ...credentials, seatId: "selected" };
	const report = await fetchPlanUsage(team, auth, ctx);
	expect(requests[0]!.url).toBe("https://ark.cn-beijing.volcengineapi.com/?Action=GetSeatAFPUsage&Version=2024-01-01");
	expect(await requests[0]!.json()).toEqual({ SeatIDs: ["selected"] });
	expect(report?.limits.map(limit => limit.id)).toEqual(["monthly"]);
	expect(report?.notes?.[0]).toMatch(/^Seat [a-f0-9]{8} · Agent Plan Team Max$/);
	expect(JSON.stringify(report)).not.toContain(auth.seatId);
	const rotated = await fetchPlanUsage(team, { ...auth, accessKeyId: "another" }, ctx);
	expect(rotated?.metadata?.accountId).toBe(report?.metadata?.accountId);
	expect(await fetchPlanUsage(team, { ...auth, seatId: "missing" }, ctx)).toBeNull();
});

test("Failures never fabricate a quota or leak errors; unavailable tier still permits a real zero", async () => {
	for (const response of [
		new Response(null, { status: 403 }), new Response("invalid"),
		Response.json({ ResponseMetadata: { Error: { Code: "Denied" } }, Result: { AFPWeekly: bucket } }),
		Response.json({ Result: {
			AFPFiveHour: { Used: "0", Quota: "1".repeat(100) },
			AFPWeekly: { Used: null, Quota: 20 }, AFPMonthly: { Used: "", Quota: "1" },
		} }),
	]) {
		expect(await fetchPlanUsage(personal, credentials, { fetch: async () => response })).toBeNull();
	}
	const report = await fetchPlanUsage(coding, credentials, { async fetch(url) {
		if (String(url).includes("GetPersonalPlan")) throw new Error(credentials.secretAccessKey);
		return Response.json({ Result: { QuotaUsage: [{ Level: "5h", Percent: 0 }, { Level: "monthly", Percent: -1 }] } });
	} });
	expect(report?.limits).toHaveLength(1);
	expect(report?.limits[0]?.amount.remaining).toBe(100);
	expect(JSON.stringify(report)).not.toContain(credentials.secretAccessKey);
});
