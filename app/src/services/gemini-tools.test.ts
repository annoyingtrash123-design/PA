import { afterEach, describe, expect, it, vi } from "vitest";
import { generate } from "./gemini";

const ok = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
const bad = (msg: string) => new Response(JSON.stringify({ error: { message: msg } }), { status: 400 });

afterEach(() => vi.unstubAllGlobals());

describe("reading the linked news articles", () => {
  it("asks with the URL tool (and without JSON mode) when links should be read", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return ok('{"briefing":"hi"}');
    });
    const t = await generate({ system: "s", user: "u", json: true, readLinks: true, key: "k", model: "gemini-test-a", bypassBudget: true });
    expect(t).toContain("briefing");
    expect(bodies[0].tools).toEqual([{ url_context: {} }]);
    expect((bodies[0].generationConfig as Record<string, unknown>).responseMimeType).toBeUndefined();
  });
  it("falls back to a plain JSON request when the model refuses the tool", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1 ? bad("Tool url_context is not supported for this model") : ok('{"briefing":"hi"}');
    });
    await generate({ system: "s", user: "u", json: true, readLinks: true, key: "k", model: "gemini-test-b", bypassBudget: true });
    expect(bodies).toHaveLength(2);
    expect(bodies[1].tools).toBeUndefined();
    expect((bodies[1].generationConfig as Record<string, unknown>).responseMimeType).toBe("application/json");
  });
  it("leaves ordinary requests alone", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return ok("{}");
    });
    await generate({ system: "s", user: "u", json: true, key: "k", model: "gemini-test-c", bypassBudget: true });
    expect(bodies[0].tools).toBeUndefined();
  });
});

describe("Google busy (503)", () => {
  it("waits, tries again, and doesn't count the busy reply", async () => {
    const { _setBusyRetryMs } = await import("./gemini");
    _setBusyRetryMs(1);
    let n = 0;
    vi.stubGlobal("fetch", async () => (++n === 1 ? new Response(JSON.stringify({ error: { message: "The model is overloaded" } }), { status: 503 }) : ok("hello")));
    const t = await generate({ system: "s", user: "u", key: "k", model: "gemini-test-d", bypassBudget: true });
    expect(t).toBe("hello");
    expect(n).toBe(2);
  });
});

describe("streamed replies", () => {
  it("joins the text of every chunk and leaves out thoughts", async () => {
    const { readSse } = await import("./gemini");
    const chunk = (parts: unknown[]) => `data: ${JSON.stringify({ candidates: [{ content: { parts } }] })}\n\n`;
    const body = chunk([{ text: "thinking…", thought: true }]) + chunk([{ text: '{"briefing":"Morn' }]) + chunk([{ text: 'ing!"}' }]);
    let n = 0;
    const t = await readSse(new Response(body), () => n++);
    expect(t).toBe('{"briefing":"Morning!"}');
    expect(n).toBeGreaterThan(0);
  });
  it("asks the streaming endpoint when streaming", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      urls.push(u);
      return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi there" }] } }] })}\n\n`);
    });
    const t = await generate({ system: "s", user: "u", key: "k", model: "gemini-test-e", bypassBudget: true, stream: true });
    expect(t).toBe("hi there");
    expect(urls[0]).toContain(":streamGenerateContent?alt=sse");
  });
});

describe("a retired model", () => {
  it("picks the newest plain flash model from Google's list", async () => {
    const { pickFlash } = await import("./gemini");
    const m = (name: string, methods = ["generateContent"]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
    const list = [m("gemini-3.8-flash"), m("gemini-4.0-flash-lite"), m("gemini-4.0-flash-preview-0901"), m("gemini-4.0-flash"), m("gemini-4.0-flash-tts"), m("gemini-4.5-pro"), m("gemini-5.0-flash", ["embedContent"])];
    expect(pickFlash(list, "gemini-3.8-flash")).toBe("gemini-4.0-flash");
    expect(pickFlash([m("gemini-3.8-flash")], "gemini-3.8-flash")).toBeNull();
  });
});

describe("thinking settings", () => {
  it("starts with the lightest setting and steps down when the model refuses it, remembering the answer", async () => {
    const { thinkingLadder } = await import("./gemini");
    expect(thinkingLadder("gemini-3.8-flash")[0]).toEqual({ thinkingLevel: "minimal" });
    expect(thinkingLadder("gemini-3.8-pro")[0]).toEqual({ thinkingLevel: "low" });
    expect(thinkingLadder("gemini-2.5-flash")[0]).toEqual({ thinkingBudget: 0 });
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const sent: unknown[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      const cfg = JSON.parse(String(init.body)).generationConfig.thinkingConfig;
      sent.push(cfg ?? null);
      return cfg?.thinkingLevel === "minimal" ? bad("Invalid value for thinking_level: minimal") : ok("fine");
    });
    expect(await generate({ system: "s", user: "u", key: "k", model: "gemini-9.9-flash", bypassBudget: true })).toBe("fine");
    expect(sent).toEqual([{ thinkingLevel: "minimal" }, { thinkingLevel: "low" }]);
    // next time it goes straight to the one that worked
    await generate({ system: "s", user: "u", key: "k", model: "gemini-9.9-flash", bypassBudget: true });
    expect(sent[2]).toEqual({ thinkingLevel: "low" });
  });
});

describe("the fast model", () => {
  it("picks Google's newest plain flash-lite model, by its real name", async () => {
    const { pickLite } = await import("./gemini");
    const m = (name: string, methods = ["generateContent"]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
    expect(pickLite([m("gemini-3.8-flash"), m("gemini-2.5-flash-lite"), m("gemini-3.5-flash-lite-preview-09"), m("gemini-3.5-flash-lite"), m("gemini-3.5-flash-lite-tts")])).toBe("gemini-3.5-flash-lite");
    expect(pickLite([m("gemini-3.8-flash")])).toBeNull();
  });
  it("summaries go to the fast model first, and fall back to the chosen model if it fails", async () => {
    const store = new Map<string, string>([["pa-gemini-key", "k"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.includes("/models?")) return new Response(JSON.stringify({ models: [{ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] }] }));
      const model = /models\/([^:]+):/.exec(u)![1];
      asked.push(model);
      return model.includes("lite") ? bad("model is having a moment") : ok("hello from the main model");
    });
    const t = await generate({ system: "s", user: "u", fast: true, bypassBudget: true });
    expect(t).toBe("hello from the main model");
    expect(asked[0]).toBe("gemini-3.5-flash-lite");
    expect(asked.length).toBe(2);
  });
});
