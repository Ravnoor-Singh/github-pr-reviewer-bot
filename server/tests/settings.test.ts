import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { signSession, type AuthUser } from "../src/middleware/auth";
import { User } from "../src/models/User";
import { decryptToken } from "../src/utils/crypto";
import { fakeQuery } from "./helpers";

const OWNER = "aaaaaaaaaaaaaaaaaaaaaaaa";
const user: AuthUser = { id: OWNER, githubLogin: "alice", role: "user", isDemo: false };
const demoUser: AuthUser = { id: "demo", githubLogin: "demo", role: "demo", isDemo: true };
const cookieFor = (u: AuthUser) => `session=${signSession(u)}`;
const SECRET_KEY = "AIzaSyTestKeyValue1234567890abcd";

let stored: any;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  stored = { _id: OWNER, llmProvider: null, llmModel: null, llmApiKey: null,
    llmKeyLast4: null, llmKeyUpdatedAt: null };
  vi.spyOn(User, "findById").mockImplementation((() => fakeQuery(stored)) as any);
  vi.spyOn(User, "findByIdAndUpdate").mockImplementation(((_id: any, update: any) => {
    Object.assign(stored, update.$set);
    return fakeQuery(stored);
  }) as any);
  fetchMock = vi.fn(async () => ({
    ok: true, status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }),
    text: async () => "",
  }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("BYOK LLM settings", () => {
  it("saves the key encrypted and only ever returns a masked status", async () => {
    const app = createApp();
    const res = await request(app).put("/api/settings/llm")
      .set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash",
      hasKey: true, keyMasked: `••••${SECRET_KEY.slice(-4)}`, usingOwnKey: true });
    expect(JSON.stringify(res.body)).not.toContain(SECRET_KEY);
    // Stored value is an AES-256-GCM envelope, not the plaintext.
    expect(stored.llmApiKey.ciphertext).not.toContain(SECRET_KEY);
    expect(decryptToken(stored.llmApiKey)).toBe(SECRET_KEY);

    const get = await request(app).get("/api/settings/llm").set("Cookie", cookieFor(user));
    expect(get.status).toBe(200);
    expect(get.body.data.hasKey).toBe(true);
    expect(JSON.stringify(get.body)).not.toContain(SECRET_KEY);
    expect(JSON.stringify(get.body)).not.toContain(stored.llmApiKey.ciphertext);
  });

  it("requires a key on first save, allows model-only update after", async () => {
    const app = createApp();
    const first = await request(app).put("/api/settings/llm")
      .set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash" });
    expect(first.status).toBe(400);
    await request(app).put("/api/settings/llm").set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    const update = await request(app).put("/api/settings/llm")
      .set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash-lite" });
    expect(update.status).toBe(200);
    expect(update.body.data.model).toBe("gemini-2.5-flash-lite");
    expect(decryptToken(stored.llmApiKey)).toBe(SECRET_KEY);
  });

  it("test connection uses the pasted key and never echoes it", async () => {
    const app = createApp();
    const res = await request(app).post("/api/settings/llm/test")
      .set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ok: true, provider: "gemini", model: "gemini-2.5-flash" });
    expect(JSON.stringify(res.body)).not.toContain(SECRET_KEY);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(SECRET_KEY);
  });

  it("test connection failure is generic and key-free", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400,
      json: async () => ({}), text: async () => `bad key ${SECRET_KEY}` });
    const res = await request(createApp()).post("/api/settings/llm/test")
      .set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_KEY);
  });

  it("delete removes the key; demo sessions cannot write", async () => {
    const app = createApp();
    await request(app).put("/api/settings/llm").set("Cookie", cookieFor(user))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    const del = await request(app).delete("/api/settings/llm/key").set("Cookie", cookieFor(user));
    expect(del.status).toBe(200);
    expect(del.body.data.hasKey).toBe(false);
    expect(stored.llmApiKey).toBeNull();

    const demo = await request(app).put("/api/settings/llm")
      .set("Cookie", cookieFor(demoUser))
      .send({ provider: "gemini", model: "gemini-2.5-flash", apiKey: SECRET_KEY });
    expect(demo.status).toBe(403);
  });
});
