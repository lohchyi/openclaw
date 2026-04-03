import { describe, expect, it, vi } from "vitest";
import { createTestPluginApi } from "../../test/helpers/plugins/plugin-api.js";
import plugin from "./index.js";

const promptAndConfigureOllamaMock = vi.hoisted(() =>
  vi.fn(async () => ({
    config: {
      models: {
        providers: {
          ollama: {
            baseUrl: "http://127.0.0.1:11434",
            api: "ollama",
            models: [],
          },
        },
      },
    },
  })),
);
const ensureOllamaModelPulledMock = vi.hoisted(() => vi.fn(async () => {}));
const innerStreamFnMock = vi.hoisted(() =>
  vi.fn((_m: unknown, _ctx: unknown, _opts?: { apiKey?: string }) => ({}) as never),
);
const resolveEnvApiKeyMock = vi.hoisted(() => vi.fn(() => null as { apiKey: string } | null));

vi.mock("./api.js", () => ({
  promptAndConfigureOllama: promptAndConfigureOllamaMock,
  ensureOllamaModelPulled: ensureOllamaModelPulledMock,
  configureOllamaNonInteractive: vi.fn(),
  buildOllamaProvider: vi.fn(),
}));

vi.mock("./src/stream.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./src/stream.js")>();
  return {
    ...orig,
    createConfiguredOllamaStreamFn: () => innerStreamFnMock,
  };
});

vi.mock("openclaw/plugin-sdk/provider-auth", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return { ...orig };
});

vi.mock("openclaw/plugin-sdk/provider-auth-runtime", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return { ...orig, resolveEnvApiKey: resolveEnvApiKeyMock };
});

function registerProvider() {
  const registerProviderMock = vi.fn();

  plugin.register(
    createTestPluginApi({
      id: "ollama",
      name: "Ollama",
      source: "test",
      config: {},
      runtime: {} as never,
      registerProvider: registerProviderMock,
    }),
  );

  expect(registerProviderMock).toHaveBeenCalledTimes(1);
  return registerProviderMock.mock.calls[0]?.[0];
}

describe("ollama plugin", () => {
  it("does not preselect a default model during provider auth setup", async () => {
    const provider = registerProvider();

    const result = await provider.auth[0].run({
      config: {},
      prompter: {} as never,
      isRemote: false,
      openUrl: vi.fn(async () => undefined),
    });

    expect(promptAndConfigureOllamaMock).toHaveBeenCalledWith({
      cfg: {},
      prompter: {},
      isRemote: false,
      openUrl: expect.any(Function),
    });
    expect(result.configPatch).toEqual({
      models: {
        providers: {
          ollama: {
            baseUrl: "http://127.0.0.1:11434",
            api: "ollama",
            models: [],
          },
        },
      },
    });
    expect(result.defaultModel).toBeUndefined();
  });

  it("pulls the model the user actually selected", async () => {
    const provider = registerProvider();
    const config = {
      models: {
        providers: {
          ollama: {
            baseUrl: "http://127.0.0.1:11434",
            models: [],
          },
        },
      },
    };
    const prompter = {} as never;

    await provider.onModelSelected?.({
      config,
      model: "ollama/glm-4.7-flash",
      prompter,
    });

    expect(ensureOllamaModelPulledMock).toHaveBeenCalledWith({
      config,
      model: "ollama/glm-4.7-flash",
      prompter,
    });
  });

  it("wraps OpenAI-compatible payloads with num_ctx for Ollama compat routes", () => {
    const provider = registerProvider();
    let payloadSeen: Record<string, unknown> | undefined;
    const baseStreamFn = vi.fn((_model, _context, options) => {
      const payload: Record<string, unknown> = { options: { temperature: 0.1 } };
      options?.onPayload?.(payload, _model);
      payloadSeen = payload;
      return {} as never;
    });

    const wrapped = provider.wrapStreamFn?.({
      config: {
        models: {
          providers: {
            ollama: {
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:11434/v1",
              models: [],
            },
          },
        },
      },
      provider: "ollama",
      modelId: "qwen3:32b",
      model: {
        api: "openai-completions",
        provider: "ollama",
        id: "qwen3:32b",
        baseUrl: "http://127.0.0.1:11434/v1",
        contextWindow: 202_752,
      },
      streamFn: baseStreamFn,
    });

    expect(typeof wrapped).toBe("function");
    void wrapped?.({} as never, {} as never, {});
    expect(baseStreamFn).toHaveBeenCalledTimes(1);
    expect((payloadSeen?.options as Record<string, unknown> | undefined)?.num_ctx).toBe(202752);
  });

  it("wraps native Ollama payloads with top-level think=false when thinking is off", () => {
    const provider = registerProvider();
    let payloadSeen: Record<string, unknown> | undefined;
    const baseStreamFn = vi.fn((_model, _context, options) => {
      const payload: Record<string, unknown> = {
        messages: [],
        options: { num_ctx: 65536 },
        stream: true,
      };
      options?.onPayload?.(payload, _model);
      payloadSeen = payload;
      return {} as never;
    });

    const wrapped = provider.wrapStreamFn?.({
      config: {
        models: {
          providers: {
            ollama: {
              api: "ollama",
              baseUrl: "http://127.0.0.1:11434",
              models: [],
            },
          },
        },
      },
      provider: "ollama",
      modelId: "qwen3.5:9b",
      thinkingLevel: "off",
      model: {
        api: "ollama",
        provider: "ollama",
        id: "qwen3.5:9b",
        baseUrl: "http://127.0.0.1:11434",
        contextWindow: 131_072,
      },
      streamFn: baseStreamFn,
    });

    expect(typeof wrapped).toBe("function");
    void wrapped?.(
      {
        api: "ollama",
        provider: "ollama",
        id: "qwen3.5:9b",
      } as never,
      {} as never,
      {},
    );
    expect(baseStreamFn).toHaveBeenCalledTimes(1);
    expect(payloadSeen?.think).toBe(false);
    expect((payloadSeen?.options as Record<string, unknown> | undefined)?.think).toBeUndefined();
  });

  describe("resolveSyntheticAuth", () => {
    it("returns synthetic auth for HTTP endpoints", () => {
      const provider = registerProvider();
      for (const baseUrl of [
        "http://localhost:11434",
        "http://127.0.0.1:11434",
        "http://192.168.4.50:11434",
        "http://10.0.0.5:11434",
        "http://gpu-node-server:11434",
        "http://myhost.local:11434",
      ]) {
        const result = provider.resolveSyntheticAuth?.({
          providerConfig: { baseUrl, api: "ollama", models: [] },
        });
        expect(result).toEqual(
          expect.objectContaining({ apiKey: "ollama-local", mode: "api-key" }),
        );
      }
    });

    it("returns undefined for HTTPS endpoints on public hosts", () => {
      const provider = registerProvider();
      for (const baseUrl of [
        "https://ollama.com",
        "https://my-ollama.example.com:11434",
        "https://cloud.ollama.ai",
      ]) {
        const result = provider.resolveSyntheticAuth?.({
          providerConfig: { baseUrl, api: "ollama", models: [] },
        });
        expect(result).toBeUndefined();
      }
    });

    it("returns synthetic auth for HTTPS endpoints on private/local hosts", () => {
      const provider = registerProvider();
      for (const baseUrl of [
        "https://localhost:11434",
        "https://192.168.1.100:11434",
        "https://10.0.0.5:11434",
        "https://ollama.local:443",
        "https://ollama.internal:443",
        "https://gpu-node-server:11434",
      ]) {
        const result = provider.resolveSyntheticAuth?.({
          providerConfig: { baseUrl, api: "ollama", models: [] },
        });
        expect(result).toEqual(
          expect.objectContaining({ apiKey: "ollama-local", mode: "api-key" }),
        );
      }
    });

    it("returns synthetic auth when no baseUrl is configured", () => {
      const provider = registerProvider();
      const result = provider.resolveSyntheticAuth?.({
        providerConfig: { api: "ollama", models: [{ id: "test" }] },
      });
      expect(result).toEqual(expect.objectContaining({ apiKey: "ollama-local" }));
    });

    it("returns undefined when no provider config is present", () => {
      const provider = registerProvider();
      const result = provider.resolveSyntheticAuth?.({
        providerConfig: undefined,
      });
      expect(result).toBeUndefined();
    });
  });

  describe("createStreamFn key injection", () => {
    it("returns inner stream function unwrapped when apiKey is the default marker", () => {
      resolveEnvApiKeyMock.mockReturnValue(null);
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {
          models: {
            providers: {
              ollama: { baseUrl: "http://localhost:11434", apiKey: "ollama-local" },
            },
          },
        },
        model: { id: "test", provider: "ollama", api: "ollama" },
      });
      // "ollama-local" is the synthetic marker — no wrapping, returns inner fn directly
      expect(streamFn).toBe(innerStreamFnMock);
    });

    it("injects env-var resolved key into stream options", () => {
      resolveEnvApiKeyMock.mockReturnValue({ apiKey: "resolved-cloud-key" });
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {
          models: {
            providers: {
              ollama: { baseUrl: "https://ollama.com", apiKey: "OLLAMA_API_KEY" },
            },
          },
        },
        model: { id: "test", provider: "ollama", api: "ollama" },
      });
      // Should be a wrapper, not the raw inner fn
      expect(streamFn).not.toBe(innerStreamFnMock);

      innerStreamFnMock.mockClear();
      void streamFn?.({} as never, {} as never, {});
      expect(innerStreamFnMock).toHaveBeenCalledTimes(1);
      const passedOpts = innerStreamFnMock.mock.calls[0]?.[2];
      expect(passedOpts?.apiKey).toBe("resolved-cloud-key");
    });

    it("falls back to inline key when resolveEnvApiKey returns null", () => {
      resolveEnvApiKeyMock.mockReturnValue(null);
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {
          models: {
            providers: {
              ollama: { baseUrl: "https://ollama.com", apiKey: "sk-my-inline-token" },
            },
          },
        },
        model: { id: "test", provider: "ollama", api: "ollama" },
      });
      expect(streamFn).not.toBe(innerStreamFnMock);

      innerStreamFnMock.mockClear();
      void streamFn?.({} as never, {} as never, {});
      expect(innerStreamFnMock).toHaveBeenCalledTimes(1);
      const passedOpts = innerStreamFnMock.mock.calls[0]?.[2];
      expect(passedOpts?.apiKey).toBe("sk-my-inline-token");
    });

    it("does not inject unresolved env-var marker as a literal key", () => {
      resolveEnvApiKeyMock.mockReturnValue(null);
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {
          models: {
            providers: {
              ollama: { baseUrl: "https://ollama.com", apiKey: "OLLAMA_API_KEY" },
            },
          },
        },
        model: { id: "test", provider: "ollama", api: "ollama" },
      });
      // Env var unset + config is a known marker → should NOT inject the marker string
      expect(streamFn).toBe(innerStreamFnMock);
    });

    it("does not override an existing apiKey in options", () => {
      resolveEnvApiKeyMock.mockReturnValue({ apiKey: "resolved-cloud-key" });
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {
          models: {
            providers: {
              ollama: { baseUrl: "https://ollama.com", apiKey: "OLLAMA_API_KEY" },
            },
          },
        },
        model: { id: "test", provider: "ollama", api: "ollama" },
      });

      innerStreamFnMock.mockClear();
      void streamFn?.({} as never, {} as never, { apiKey: "caller-provided-key" } as never);
      expect(innerStreamFnMock).toHaveBeenCalledTimes(1);
      const passedOpts = innerStreamFnMock.mock.calls[0]?.[2];
      expect(passedOpts?.apiKey).toBe("caller-provided-key");
    });

    it("returns inner stream function unwrapped when no provider config is present", () => {
      resolveEnvApiKeyMock.mockReturnValue(null);
      const provider = registerProvider();
      const streamFn = provider.createStreamFn?.({
        config: {},
        model: { id: "test", provider: "ollama", api: "ollama" },
      });
      // No provider config means no apiKey — returns inner fn directly
      expect(streamFn).toBe(innerStreamFnMock);
    });
  });
});
