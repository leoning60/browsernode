import { Anthropic } from "@anthropic-ai/sdk";

import {
	APIConnectionError,
	APIConnectionTimeoutError,
	APIError,
	APIUserAbortError,
	AnthropicError,
	AuthenticationError,
	BadRequestError,
	ConflictError,
	InternalServerError,
	NotFoundError,
	PermissionDeniedError,
	RateLimitError,
	UnprocessableEntityError,
} from "@anthropic-ai/sdk";

import type { BaseChatModel } from "../base";
import { ModelProviderError, ModelRateLimitError } from "../exceptions";
import type { BaseMessage } from "../messages";
import { SchemaOptimizer } from "../schema";
import type { ChatInvokeCompletion, ChatInvokeUsage } from "../views";
import { AnthropicMessageSerializer } from "../anthropic/serializer";

export const MINIMAX_MODELS = [
	"MiniMax-M2.7",
	"MiniMax-M2.7-highspeed",
] as const;

export const MINIMAX_DEFAULT_BASE_URL = "https://api.minimax.io/anthropic";

// Parameters not supported by MiniMax's Anthropic-compatible API
const UNSUPPORTED_PARAMS = new Set([
	"top_k",
	"stop_sequences",
	"service_tier",
	"mcp_servers",
	"context_management",
	"container",
]);

interface ChatMiniMaxConfig {
	// Model configuration
	model: string;
	maxTokens?: number;
	temperature?: number | null;

	// Client initialization parameters
	apiKey?: string | null;
	baseUrl?: string | URL | null;
	timeout?: number | null;
	maxRetries?: number;
	defaultHeaders?: Record<string, string> | null;
	defaultQuery?: Record<string, unknown> | null;
}

/**
 * A wrapper around MiniMax's Anthropic-compatible chat API.
 */
export class ChatMiniMax implements BaseChatModel {
	// Model configuration
	model: string;
	maxTokens: number = 8192;
	temperature: number = 1.0;

	// Client initialization parameters
	apiKey: string | null = null;
	baseUrl: string | URL = MINIMAX_DEFAULT_BASE_URL;
	timeout: number | null = null;
	maxRetries: number = 10;
	defaultHeaders: Record<string, string> | null = null;
	defaultQuery: Record<string, unknown> | null = null;

	constructor(config: ChatMiniMaxConfig) {
		this.model = config.model;
		this.maxTokens = config.maxTokens ?? 8192;
		this.temperature = config.temperature ?? 1.0;
		this.apiKey = config.apiKey ?? process.env.MINIMAX_API_KEY ?? null;
		this.baseUrl = config.baseUrl ?? MINIMAX_DEFAULT_BASE_URL;
		this.timeout = config.timeout ?? null;
		this.maxRetries = config.maxRetries ?? 10;
		this.defaultHeaders = config.defaultHeaders ?? null;
		this.defaultQuery = config.defaultQuery ?? null;
	}

	get provider(): string {
		return "minimax";
	}

	get name(): string {
		return this.model;
	}

	private _getClientParams(): Record<string, unknown> {
		const baseParams = {
			apiKey: this.apiKey,
			baseURL: this.baseUrl,
			timeout: this.timeout,
			maxRetries: this.maxRetries,
			defaultHeaders: this.defaultHeaders,
			defaultQuery: this.defaultQuery,
		};

		const clientParams: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(baseParams)) {
			if (v !== null && v !== undefined) {
				clientParams[k] = v;
			}
		}
		return clientParams;
	}

	getClient(): Anthropic {
		return new Anthropic(this._getClientParams() as any);
	}

	private _getInvokeParams(): Record<string, unknown> {
		const params: Record<string, unknown> = {};
		// Temperature must be in (0.0, 1.0], default 1.0
		params["temperature"] = Math.max(0.001, Math.min(1.0, this.temperature));
		params["max_tokens"] = this.maxTokens;
		return params;
	}

	private _filterUnsupportedParams(
		params: Record<string, unknown>,
	): Record<string, unknown> {
		return Object.fromEntries(
			Object.entries(params).filter(([k]) => !UNSUPPORTED_PARAMS.has(k)),
		);
	}

	private _getUsage(response: Anthropic.Message): ChatInvokeUsage | null {
		const usage: ChatInvokeUsage = {
			promptTokens:
				response.usage.input_tokens +
				(response.usage.cache_read_input_tokens || 0),
			completionTokens: response.usage.output_tokens,
			totalTokens: response.usage.input_tokens + response.usage.output_tokens,
			promptCachedTokens: response.usage.cache_read_input_tokens,
			promptCacheCreationTokens: response.usage.cache_creation_input_tokens,
			promptImageTokens: null,
		};
		return usage;
	}

	async ainvoke<T = string>(
		messages: BaseMessage[],
		outputFormat?: new () => T,
	): Promise<ChatInvokeCompletion<T> | ChatInvokeCompletion<string>> {
		const [anthropicMessages, systemPrompt] =
			AnthropicMessageSerializer.serializeMessages(messages);

		// Merge multiple system messages into a single string (MiniMax requirement)
		let mergedSystem: string | undefined = undefined;
		if (systemPrompt) {
			if (typeof systemPrompt === "string") {
				mergedSystem = systemPrompt;
			} else if (Array.isArray(systemPrompt)) {
				mergedSystem = systemPrompt
					.filter((b) => b.type === "text")
					.map((b) => (b as { type: "text"; text: string }).text)
					.join("\n\n");
			}
		}

		const invokeParams = this._getInvokeParams();

		try {
			if (outputFormat === undefined) {
				const rawParams = {
					model: this.model,
					messages: anthropicMessages,
					system: mergedSystem || undefined,
					...invokeParams,
				};
				const filteredParams = this._filterUnsupportedParams(rawParams);

				const response = await this.getClient().messages.create(
					filteredParams as any,
				);

				const usage = this._getUsage(response);

				const firstContent = response.content[0];
				let responseText: string;
				if (firstContent && "text" in firstContent) {
					responseText = firstContent.text;
				} else {
					responseText = String(firstContent);
				}

				return {
					completion: responseText,
					usage,
				} as ChatInvokeCompletion<string>;
			} else {
				const toolName = outputFormat.name;
				const schema = SchemaOptimizer.createOptimizedJsonSchema(outputFormat);

				if ("title" in schema) {
					delete schema.title;
				}

				const tool: Anthropic.Tool = {
					name: toolName,
					description: `Extract information in the format of ${toolName}`,
					input_schema: {
						type: "object",
						...schema,
					},
				};

				const toolChoice: Anthropic.ToolChoiceTool = {
					type: "tool",
					name: toolName,
				};

				const rawParams = {
					model: this.model,
					messages: anthropicMessages,
					tools: [tool],
					system: mergedSystem || undefined,
					tool_choice: toolChoice,
					...invokeParams,
				};
				const filteredParams = this._filterUnsupportedParams(rawParams);

				const response = await this.getClient().messages.create(
					filteredParams as any,
				);

				const usage = this._getUsage(response);

				for (const contentBlock of response.content) {
					if ("type" in contentBlock && contentBlock.type === "tool_use") {
						try {
							return {
								completion: contentBlock.input as T,
								usage,
							} as ChatInvokeCompletion<T>;
						} catch (e) {
							if (typeof contentBlock.input === "string") {
								const data = JSON.parse(contentBlock.input);
								return {
									completion: data as T,
									usage,
								} as ChatInvokeCompletion<T>;
							}
							throw e;
						}
					}
				}

				throw new Error("Expected tool use in response but none found");
			}
		} catch (error) {
			if (error instanceof APIConnectionError) {
				throw new ModelProviderError(error.message, 502, this.name);
			} else if (error instanceof RateLimitError) {
				throw new ModelRateLimitError(error.message, 429, this.name);
			} else if (error instanceof AnthropicError) {
				throw new ModelProviderError(error.message, 502, this.name);
			} else {
				throw new ModelProviderError(String(error), 502, this.name);
			}
		}
	}
}
