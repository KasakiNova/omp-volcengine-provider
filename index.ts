import { existsSync } from "node:fs";
import { readModelCaches } from "@oh-my-pi/pi-catalog/model-cache";
import { DEFAULT_CACHE_TTL_MS } from "@oh-my-pi/pi-catalog/model-manager";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { ModelsConfigFile } from "@oh-my-pi/pi-coding-agent/config/models-config";
import { configuredProviderIconValue, setConfiguredProviderIcons } from "@oh-my-pi/pi-coding-agent/config/provider-icons";
import { createRoot, effect } from "@oh-my-pi/pi-tui";
import { ensureProviderIcon } from "./icon";
import { generateSeedream } from "./images";
import { autoModel, fetchPaygoModels, fetchPlanModels, paygo, planModels, plans } from "./models";
import { clearCredentials, paygoLogin, planLogin, queryCredentials } from "./secrets";
import { fetchPlanUsage } from "./usage";

const providers = [...plans, paygo];
const paygoRefreshError = "未获取到按量付费模型。请检查普通方舟 API Key、权限和网络，再到 /model 选择该提供商按 F5 刷新。";

function readIcons(file: string): Record<string, string> | undefined {
	// Do not start OMP's legacy JSON migration when there is no models.yml.
	if (!existsSync(file)) return {};
	const config = ModelsConfigFile.relocate(file);
	config.invalidate();
	const current = config.tryLoad();
	if (current.status === "ok") return current.value.providerIcons ?? {};
}

function installDefaults(file: string, icon: string) {
	return createRoot(dispose => {
		// OMP republishes the profile's configured icons when the model registry reloads.
		effect(() => {
			if (providers.every(({ id }) => configuredProviderIconValue(id))) return;
			const overrides = readIcons(file);
			if (!overrides) return;
			const merged = { ...overrides };
			for (const { id } of providers) {
				if (!overrides[id]?.trim()) merged[id] = icon;
			}
			setConfiguredProviderIcons(file, merged);
		});
		return () => {
			dispose();
			const overrides = readIcons(file);
			if (overrides) setConfiguredProviderIcons(file, overrides);
		};
	});
}

export default function volcengine(pi: ExtensionAPI) {
	// OMP hydrates its active profile's models.db even offline. Static models
	// override discovered rows by ID, so retire the fallback on first success.
	const cached = readModelCaches(plans.map(plan => plan.id), DEFAULT_CACHE_TTL_MS, Date.now);
	const lifetime = new AbortController();
	for (const { id, name, baseUrl } of plans) {
		const route = {
			baseUrl, api: "openai-responses", oauth: { name, login: planLogin(id) },
			generateImage: id === "volcengine-coding-plan" ? undefined : generateSeedream,
		};
		let fallback = !cached.get(id)?.models.length;
		pi.registerProvider(id, {
			...route,
			models: fallback ? planModels(id) : [autoModel],
			async fetchDynamicModels(key) {
				const pair = key && await queryCredentials(id, key);
				const models = pair && await fetchPlanModels(id, pair, lifetime.signal);
				if (!models || lifetime.signal.aborted) {
					// An empty successful result would evict the last good native roster.
					if (!pair && fallback) return [];
					throw new Error("未更新方舟模型列表，沿用现有模型。");
				}
				if (fallback) {
					pi.registerProvider(id, { ...route, models: [autoModel] });
					fallback = false;
				}
				return models;
			},
			usage: {
				id,
				onDemandOnly: true,
				retainLastGoodOnFailure: false,
				async fetchUsage({ credential, signal }, ctx) {
					if (credential.type !== "api_key" || !credential.apiKey || signal?.aborted) return null;
					const pair = await queryCredentials(id, credential.apiKey);
					return pair && !signal?.aborted ? fetchPlanUsage(id, pair, ctx, signal) : null;
				},
			},
		});
	}

	pi.registerProvider(paygo.id, {
		baseUrl: paygo.baseUrl,
		api: "openai-responses",
		oauth: { name: paygo.name, login: paygoLogin },
		async fetchDynamicModels(key) {
			const models = key && await fetchPaygoModels(key, lifetime.signal);
			if (!models || lifetime.signal.aborted) throw new Error(paygoRefreshError);
			return models;
		},
	});

	let stopIcons: (() => void) | undefined;
	pi.on("session_start", (_event, { mode, hasUI, modelRegistry }) => {
		if (mode !== "tui" || !hasUI) return;
		stopIcons?.();
		const { credentials, keys } = modelRegistry.authStorage;
		const controller = new AbortController();
		let restore: (() => void) | undefined;
		const unsubscribe = credentials.onGeneration(startIfSignedIn);
		function startIfSignedIn() {
			if (!providers.some(({ id }) => keys.source(id)?.concrete)) return;
			unsubscribe();
			if (providers.every(({ id }) => configuredProviderIconValue(id))) return;
			const file = modelRegistry.modelsConfigPath();
			void ensureProviderIcon(file, controller.signal).then(icon => {
				if (!controller.signal.aborted) restore = installDefaults(file, icon);
			}).catch(() => {
				// A missing icon must never delay or fail login.
			});
		}
		stopIcons = () => {
			controller.abort();
			unsubscribe();
			restore?.();
		};
		startIfSignedIn();
	});
	pi.on("session_shutdown", () => {
		lifetime.abort();
		stopIcons?.();
		stopIcons = undefined;
	});

	pi.registerCommand("volcengine", {
		description: "火山方舟：登录套餐、按量付费或清除套餐查询凭据",
		async handler(_args, { ui, mode, modelRegistry }) {
			if (mode !== "tui") throw new Error("请在 OMP 交互终端中运行 /volcengine。");
			const names = plans.map(plan => plan.name);
			const clear = "清除模型与用量查询凭据";
			const action = await ui.select("火山方舟 · 登录", [...names, paygo.name, clear]);
			const { oauth, usage } = modelRegistry.authStorage;
			if (action === clear) {
				const selection = await ui.select(clear, names);
				const id = plans.find(plan => plan.name === selection)?.id;
				if (!id) return;
				const key = (await ui.input("输入要清除查询凭据的套餐 API Key（不删除登录）", undefined, { secret: true }))?.trim();
				if (!key) return;
				let deleted: boolean;
				try {
					deleted = await clearCredentials(id, key);
				} catch {
					ui.notify("无法清除查询凭据，请检查系统凭据库。", "error");
					return;
				}
				await usage.invalidate(id);
				ui.notify(deleted ? "已清除查询凭据，保留登录和模型缓存。" : "未找到对应的查询凭据。");
				return;
			}

			const provider = providers.find(p => p.name === action);
			if (!provider) return;
			const { id } = provider;
			const cancelled = new Error("已取消登录");
			try {
				await oauth.login(id, {
					onAuth: () => { throw new Error("此提供商不使用浏览器登录。"); },
					async onPrompt({ message }) {
						const value = await ui.input(message, undefined, { secret: true });
						if (value === undefined) throw cancelled;
						return value;
					},
				});
			} catch (error) {
				if (error === cancelled) return;
				throw error;
			}
			if (id !== paygo.id) await usage.invalidate(id);
			// Native /login refreshes the provider itself; this menu signs in directly.
			await modelRegistry.refreshDiscoverableProviders([id], "online").catch(() => {
				ui.notify("模型列表刷新失败，沿用现有模型。", "warning");
			});
			if (id === paygo.id && !modelRegistry.getProviderModels(id).length) {
				ui.notify(paygoRefreshError, "warning");
				return;
			}
			ui.notify(`${provider.name} 已登录。用 /model 选择模型。`);
		},
	});
}
