import { describe, it, expect, vi, beforeEach } from "vitest";
import { ChatMiniMax, MINIMAX_DEFAULT_BASE_URL, MINIMAX_MODELS } from "../minimax/chat";

describe("ChatMiniMax", () => {
	const validConfig = { model: "MiniMax-M2.7", apiKey: "test-key" };

	it("creates instance with valid config", () => {
		const provider = new ChatMiniMax(validConfig);
		expect(provider).toBeDefined();
	});

	it("has correct provider name", () => {
		const provider = new ChatMiniMax(validConfig);
		expect(provider.provider).toBe("minimax");
	});

	it("has correct model name", () => {
		const provider = new ChatMiniMax(validConfig);
		expect(provider.name).toBe("MiniMax-M2.7");
	});

	it("uses default base URL", () => {
		const provider = new ChatMiniMax(validConfig);
		expect(String(provider.baseUrl)).toBe(MINIMAX_DEFAULT_BASE_URL);
	});

	it("uses custom base URL", () => {
		const provider = new ChatMiniMax({
			...validConfig,
			baseUrl: "https://custom.api.url/anthropic",
		});
		expect(String(provider.baseUrl)).toBe("https://custom.api.url/anthropic");
	});

	it("has default temperature of 1.0", () => {
		const provider = new ChatMiniMax(validConfig);
		expect(provider.temperature).toBe(1.0);
	});

	it("clamps temperature to valid range", () => {
		const provider = new ChatMiniMax({ ...validConfig, temperature: 0 });
		// Temperature 0 should be clamped to 0.001 internally during invoke
		// The stored value may be 0, but the actual API call uses clamped value
		expect(provider.temperature).toBe(0);
		// Verify invoke params clamp correctly
		const invokeParams = (provider as any)._getInvokeParams();
		expect(invokeParams["temperature"]).toBeGreaterThan(0);
		expect(invokeParams["temperature"]).toBeLessThanOrEqual(1.0);
	});

	it("accepts MiniMax-M2.7 model", () => {
		const provider = new ChatMiniMax({ ...validConfig, model: "MiniMax-M2.7" });
		expect(provider.model).toBe("MiniMax-M2.7");
	});

	it("accepts MiniMax-M2.7-highspeed model", () => {
		const provider = new ChatMiniMax({
			...validConfig,
			model: "MiniMax-M2.7-highspeed",
		});
		expect(provider.model).toBe("MiniMax-M2.7-highspeed");
	});

	it("uses MINIMAX_API_KEY env var when apiKey not provided", () => {
		process.env.MINIMAX_API_KEY = "env-api-key";
		const provider = new ChatMiniMax({ model: "MiniMax-M2.7" });
		expect(provider.apiKey).toBe("env-api-key");
		delete process.env.MINIMAX_API_KEY;
	});

	it("prefers explicit apiKey over env var", () => {
		process.env.MINIMAX_API_KEY = "env-api-key";
		const provider = new ChatMiniMax({ model: "MiniMax-M2.7", apiKey: "explicit-key" });
		expect(provider.apiKey).toBe("explicit-key");
		delete process.env.MINIMAX_API_KEY;
	});

	it("filters unsupported parameters", () => {
		const provider = new ChatMiniMax(validConfig);
		const input = {
			model: "MiniMax-M2.7",
			top_k: 40,
			temperature: 0.7,
			stop_sequences: ["END"],
			service_tier: "default",
			messages: [],
		};
		const filtered = (provider as any)._filterUnsupportedParams(input);
		expect(filtered).not.toHaveProperty("top_k");
		expect(filtered).not.toHaveProperty("stop_sequences");
		expect(filtered).not.toHaveProperty("service_tier");
		expect(filtered).toHaveProperty("temperature");
		expect(filtered).toHaveProperty("model");
	});

	it("creates a valid Anthropic client", () => {
		const provider = new ChatMiniMax(validConfig);
		const client = provider.getClient();
		expect(client).toBeDefined();
	});

	it("model list contains expected models", () => {
		expect(MINIMAX_MODELS).toContain("MiniMax-M2.7");
		expect(MINIMAX_MODELS).toContain("MiniMax-M2.7-highspeed");
	});
});

describe("ChatMiniMax integration", () => {
	const apiKey = process.env.MINIMAX_API_KEY;

	it.skipIf(!apiKey)("sends a basic chat message", async () => {
		const provider = new ChatMiniMax({
			model: "MiniMax-M2.7",
			apiKey,
			maxTokens: 50,
		});

		const result = await provider.ainvoke([
			{ role: "user", content: 'Say "test passed" and nothing else.' },
		]);

		expect(result.completion).toBeTruthy();
		expect(typeof result.completion).toBe("string");
	}, 30000);
});
