import { createProvider, resolveSettings, serviceAt } from "@waoss/providers";
import { describe, expect, it } from "vitest";

const keys = {
  OPENAI_API_KEY: "openai-key",
  OPENROUTER_API_KEY: "openrouter-key",
  GROQ_API_KEY: "groq-key",
  WAOSS_API_KEY: "custom-key",
};

describe("choosing a provider", () => {
  it("uses OpenAI and the Responses API when nothing is said", () => {
    expect(resolveSettings(keys)).toMatchObject({
      provider: "openai",
      api: "responses",
      apiKey: "openai-key",
    });
  });

  const services = [
    ["openrouter", "https://openrouter.ai/api/v1", "openrouter-key"],
    ["groq", "https://api.groq.com/openai/v1", "groq-key"],
    ["ollama", "http://localhost:11434/v1", undefined],
    ["lmstudio", "http://localhost:1234/v1", undefined],
  ] as const;
  for (const [provider, baseUrl, apiKey] of services) {
    it(`knows where ${provider} is and which key it takes`, () => {
      expect(resolveSettings(keys, { provider })).toMatchObject({
        provider,
        baseUrl,
        apiKey,
        api: "chat-completions",
      });
    });
  }

  it("takes the provider from WAOSS_PROVIDER, and a flag beats both variables", () => {
    const env = { ...keys, WAOSS_PROVIDER: "groq" };
    expect(resolveSettings(env).provider).toBe("groq");
    const elsewhere = { ...env, WAOSS_BASE_URL: "http://localhost:9/v1" };
    expect(resolveSettings(elsewhere).provider).toBe("custom");
    expect(resolveSettings(elsewhere, { provider: "openrouter" }).provider).toBe("openrouter");
  });

  it("rejects a name it does not know", () => {
    expect(() => resolveSettings({}, { provider: "toString" })).toThrow("Unknown provider");
  });
});

describe("keys stay with their own server", () => {
  it("sends no service key to an address you typed", () => {
    const settings = resolveSettings(keys, { baseUrl: "https://my.example/v1" });
    expect(settings.apiKey).toBe("custom-key");
  });

  it("is not fooled by look-alikes or plain http", () => {
    for (const url of [
      "https://api.groq.com.evil.example/openai/v1",
      "http://api.groq.com/openai/v1",
      "https://openrouter.ai:8443/api/v1",
    ]) {
      expect(serviceAt(url)).toBeUndefined();
      expect(resolveSettings({ GROQ_API_KEY: "g" }, { baseUrl: url }).apiKey).toBeUndefined();
    }
  });

  it("recognises a service given by its address", () => {
    const settings = resolveSettings(keys, { baseUrl: "https://api.groq.com/openai/v1" });
    expect(settings).toMatchObject({ provider: "groq", apiKey: "groq-key" });
  });

  it("asks for the right variable when the key is missing", () => {
    const settings = resolveSettings(
      { WAOSS_API_KEY: "custom-key" },
      { provider: "openrouter", model: "m" },
    );
    expect(() => createProvider(settings)).toThrow("OPENROUTER_API_KEY");
  });
});
