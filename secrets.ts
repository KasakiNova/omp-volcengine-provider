import type { ProviderConfig } from "@oh-my-pi/pi-coding-agent";
import type { PlanCredentials, PlanProvider } from "./ark";

type Login = NonNullable<ProviderConfig["oauth"]>["login"];
type Address = { service: string; name: string };
export interface Vault {
	get(address: Address): Promise<string | null>;
	set(entry: Address & { value: string }): Promise<void>;
	delete(address: Address): Promise<boolean>;
}

function digest(value: string) {
	return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function address(provider: PlanProvider, key: string): Address {
	const env = process.env;
	const profile = [env.PI_CONFIG_DIR || ".omp", env.OMP_PROFILE ?? env.PI_PROFILE ?? "", env.PI_CODING_AGENT_DIR || ""];
	return { service: `omp-volcengine-provider:${digest(JSON.stringify(profile))}:${provider}`, name: digest(key) };
}

export const paygoLogin: Login = async ({ onPrompt, signal }) => {
	signal?.throwIfAborted();
	const key = (await onPrompt({ message: "普通方舟 API Key（按量付费，不抵扣套餐）", secret: true })).trim();
	signal?.throwIfAborted();
	if (!key) throw new Error("请输入按量付费 API Key。");
	return key;
};

export function planLogin(provider: PlanProvider, vault: Vault = Bun.secrets): Login {
	return async ({ onPrompt, signal }) => {
		async function ask(message: string, allowEmpty = false) {
			signal?.throwIfAborted();
			const answer = await onPrompt({ message, secret: true, allowEmpty });
			signal?.throwIfAborted();
			const value = answer.trim();
			if (!value && !allowEmpty) throw new Error(`${message} 不能为空`);
			return value;
		}

		const key = await ask("方舟套餐 API Key");
		const accessKeyId = await ask("选填 Access Key ID（模型与用量查询）\n在此获取：https://console.volcengine.com/user/security", true);
		if (!accessKeyId) return key;
		const credentials: PlanCredentials = { accessKeyId, secretAccessKey: await ask("Secret Access Key") };
		if (provider === "volcengine-agent-plan-team") {
			const seatId = await ask("选填企业席位 ID（Seat ID，仅查用量时需要）", true);
			if (seatId) credentials.seatId = seatId;
		}
		try {
			await vault.set({ ...address(provider, key), value: JSON.stringify(credentials) });
		} catch {
			throw new Error("系统凭据库写入失败。请解锁凭据库，或重新登录时跳过查询配置。");
		}
		return key;
	};
}

export async function queryCredentials(provider: PlanProvider, key: string, vault: Vault = Bun.secrets): Promise<PlanCredentials | null> {
	try {
		const value = await vault.get(address(provider, key));
		if (!value) return null;
		const { accessKeyId, secretAccessKey, seatId } = JSON.parse(value);
		if (typeof accessKeyId !== "string" || !accessKeyId.trim() || typeof secretAccessKey !== "string" || !secretAccessKey.trim()) return null;
		if (provider === "volcengine-agent-plan-team" && typeof seatId === "string" && seatId.trim()) {
			return { accessKeyId, secretAccessKey, seatId };
		}
		return { accessKeyId, secretAccessKey };
	} catch {
		// A locked vault or damaged record must not disable inference.
		return null;
	}
}

export async function clearCredentials(provider: PlanProvider, key: string, vault: Vault = Bun.secrets) {
	return vault.delete(address(provider, key));
}
