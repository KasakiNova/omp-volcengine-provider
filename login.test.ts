import { expect, test } from "bun:test";
import { clearCredentials, paygoLogin, planLogin, queryCredentials, type Vault } from "./secrets";
import type { PlanProvider } from "./ark";

const personal = "volcengine-agent-plan";
const team = "volcengine-agent-plan-team";

function fixture() {
	const store = new Map<string, string>();
	const vault: Vault = {
		async get({ service, name }) { return store.get(`${service}/${name}`) ?? null; },
		async set({ service, name, value }) { store.set(`${service}/${name}`, value); },
		async delete({ service, name }) { return store.delete(`${service}/${name}`); },
	};
	function login(provider: PlanProvider, ...answers: string[]) {
		let step = 0;
		return planLogin(provider, vault)({
			onAuth: () => { throw new Error("unexpected browser"); },
			async onPrompt(prompt) {
				expect(prompt.secret).toBe(true);
				const answer = answers.shift();
				if (++step === 2) {
					expect(prompt.allowEmpty).toBe(true);
					expect(prompt.message).toContain("选填 Access Key ID");
					expect(prompt.message).toContain("模型与用量查询");
					expect(prompt.message).toContain("在此获取：https://console.volcengine.com/user/security");
				}
				if (step === 4) expect(prompt.allowEmpty).toBe(true);
				if (answer === undefined) throw new Error("cancelled");
				return answer;
			},
		});
	}
	return { store, vault, login };
}

test("pay-as-you-go requires only a masked, nonblank API key and warns about billing", async () => {
	let prompts = 0;
	const login = (answer: string) => paygoLogin({
		onAuth: () => { throw new Error("unexpected browser"); },
		async onPrompt(prompt) {
			expect(prompt.secret).toBe(true);
			expect(prompt.message).toContain("按量付费");
			prompts++;
			return answer;
		},
	});
	expect(await login(" paid-test ")).toBe("paid-test");
	expect(prompts).toBe(1);
	await expect(login("  ")).rejects.toThrow("API Key");
});

test("blank AK skips optional queries and never erases an existing binding", async () => {
	const { vault, login } = fixture();
	expect(await login(personal, " fake-key ", "")).toBe("fake-key");
	expect(await queryCredentials(personal, "fake-key", vault)).toBeNull();
	await login(personal, "fake-key", "fake-ak", "fake-sk");
	await login(personal, "fake-key", "   ");
	expect(await queryCredentials(personal, "fake-key", vault)).toEqual({ accessKeyId: "fake-ak", secretAccessKey: "fake-sk" });
});

test("cancellation and missing required values leave the vault untouched", async () => {
	const { login, store } = fixture();
	await expect(login(personal, " ")).rejects.toThrow("API Key");
	await expect(login(personal, "fake-key")).rejects.toThrow("cancelled");
	await expect(login(personal, "fake-key", "fake-ak", "")).rejects.toThrow("Secret Access Key");
	await expect(login(team, "fake-key", "fake-ak", "fake-sk")).rejects.toThrow("cancelled");
	expect(store.size).toBe(0);
});

test("enterprise model discovery keeps the new key pair but not an old seat when Seat ID is blank", async () => {
	const { login, vault } = fixture();
	await login(team, "fake-key", "old-ak", "old-sk", "old-seat");
	expect(await login(team, "fake-key", "new-ak", "new-sk", " ")).toBe("fake-key");
	expect(await queryCredentials(team, "fake-key", vault)).toEqual({ accessKeyId: "new-ak", secretAccessKey: "new-sk" });
});

test("different plans and keys keep independent query credentials, including after removal", async () => {
	const { login, store, vault } = fixture();
	expect(await login(team, "fake-key", "team-ak", "team-sk", "seat-1")).toBe("fake-key");
	await login(personal, "fake-key", "personal-ak", "personal-sk");
	await login(personal, "fake-key-2", "other-ak", "other-sk");
	for (const [address, payload] of store) {
		expect(address).toMatch(/\/[a-f0-9]{64}$/);
		expect(address + payload).not.toContain("fake-key");
	}
	expect(await clearCredentials(personal, "fake-key", vault)).toBe(true);
	expect(await queryCredentials(personal, "fake-key", vault)).toBeNull();
	expect(await queryCredentials(team, "fake-key", vault)).toEqual({ accessKeyId: "team-ak", secretAccessKey: "team-sk", seatId: "seat-1" });
	expect((await queryCredentials(personal, "fake-key-2", vault))?.accessKeyId).toBe("other-ak");
});

test("a locked vault never exposes diagnostics or blocks API-key-only login", async () => {
	const { login, vault } = fixture();
	vault.get = vault.set = async () => { throw new Error("sensitive diagnostic"); };
	await expect(login(personal, "fake-key", "fake-ak", "fake-sk")).rejects.toThrow(/^系统凭据库写入失败。请解锁凭据库，或重新登录时跳过查询配置。$/);
	expect(await queryCredentials(personal, "fake-key", vault)).toBeNull();
	expect(await login(personal, "fake-key", "")).toBe("fake-key");
});
