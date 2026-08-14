import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allToolNames, createAllTools, createTool, createToolDefinition } from "../src/core/tools/index.ts";
import { createModlensTool, type ModlensOperations } from "../src/index.ts";

const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

function getTextOutput(result: { content: { type: string; text?: string }[] }): string {
	return (
		result.content
			?.filter((c) => c.type === "text")
			.map((c) => c.text ?? "")
			.join("\n") || ""
	);
}

function writeTinyPng(testDir: string): void {
	writeFileSync(join(testDir, "img.png"), TINY_PNG);
}

describe("modlens tool", () => {
	let testDir: string;

	beforeEach(() => {
		testDir = join(tmpdir(), `coding-agent-modlens-test-${Date.now()}`);
		mkdirSync(testDir, { recursive: true });
		vi.stubEnv("GEMINI_API_KEY", "");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		rmSync(testDir, { recursive: true, force: true });
	});

	function mockOperations(overrides?: Partial<ModlensOperations>): ModlensOperations {
		return {
			access: vi.fn(async () => {}),
			readFile: vi.fn(async () => TINY_PNG),
			detectImageMimeType: vi.fn(async () => "image/png"),
			askVision: vi.fn(async () => "A red square on a white background."),
			...overrides,
		};
	}

	it("is registered in the core tool registry", () => {
		expect(allToolNames.has("modlens")).toBe(true);
		expect(createAllTools(testDir).modlens.name).toBe("modlens");
		expect(createTool("modlens", testDir).name).toBe("modlens");
		expect(createToolDefinition("modlens", testDir).name).toBe("modlens");
	});

	it("throws a helpful error when no Gemini API key is available", async () => {
		const tool = createModlensTool(testDir, { operations: mockOperations() });
		await expect(tool.execute("call-1", { path: "img.png", prompt: "What is this?" })).rejects.toThrow(
			/GEMINI_API_KEY/,
		);
	});

	it("analyzes an image and returns the vision answer as text", async () => {
		const askVision = vi.fn(async () => "A red square on a white background.");
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			operations: mockOperations({ askVision }),
		});
		writeTinyPng(testDir);

		const result = await tool.execute("call-2", { path: "img.png", prompt: "Describe this image" });

		expect(getTextOutput(result)).toBe("A red square on a white background.");
		expect(askVision).toHaveBeenCalledWith(
			expect.objectContaining({
				path: join(testDir, "img.png"),
				prompt: "Describe this image",
				mimeType: "image/png",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
			}),
			undefined,
		);
	});

	it("passes an explicit model override through to the vision call", async () => {
		const askVision = vi.fn(async () => "A red square.");
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			operations: mockOperations({ askVision }),
		});

		await tool.execute("call-3", { path: "img.png", prompt: "Describe", model: "gemini-2.0-flash" });

		expect(askVision).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-2.0-flash" }), undefined);
	});

	it("rejects non-image files", async () => {
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			operations: mockOperations({
				detectImageMimeType: vi.fn(async () => null),
			}),
		});
		writeFileSync(join(testDir, "notes.txt"), "not an image");

		await expect(tool.execute("call-4", { path: "notes.txt", prompt: "Read this" })).rejects.toThrow(/Not an image/);
	});

	it("propagates vision API errors", async () => {
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			operations: mockOperations({
				askVision: vi.fn(async () => {
					throw new Error("Gemini vision API error 400: bad request");
				}),
			}),
		});

		await expect(tool.execute("call-5", { path: "img.png", prompt: "Describe" })).rejects.toThrow(
			/Gemini vision API error 400/,
		);
	});

	it("propagates filesystem errors for missing files using default operations", async () => {
		const tool = createModlensTool(testDir, { apiKey: "test-key" });
		await expect(tool.execute("call-6", { path: "missing.png", prompt: "Describe" })).rejects.toThrow(
			/ENOENT|not found/i,
		);
	});

	it("reads the API key from the environment when no option is provided", async () => {
		vi.stubEnv("GEMINI_API_KEY", "env-key");
		const askVision = vi.fn(async () => "A red square.");
		const tool = createModlensTool(testDir, { operations: mockOperations({ askVision }) });

		await tool.execute("call-7", { path: "img.png", prompt: "Describe" });

		expect(askVision).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "env-key" }), undefined);
	});

	it("prefers the apiKey option over the environment variable", async () => {
		vi.stubEnv("GEMINI_API_KEY", "env-key");
		const askVision = vi.fn(async () => "A red square.");
		const tool = createModlensTool(testDir, {
			apiKey: "option-key",
			operations: mockOperations({ askVision }),
		});

		await tool.execute("call-8", { path: "img.png", prompt: "Describe" });

		expect(askVision).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "option-key" }), undefined);
	});

	it("uses the tool-level model option as the default", async () => {
		const askVision = vi.fn(async () => "A red square.");
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			model: "gemini-2.0-flash",
			operations: mockOperations({ askVision }),
		});

		await tool.execute("call-9", { path: "img.png", prompt: "Describe" });

		expect(askVision).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-2.0-flash" }), undefined);
	});

	it("prefers the per-call model over the tool-level model", async () => {
		const askVision = vi.fn(async () => "A red square.");
		const tool = createModlensTool(testDir, {
			apiKey: "test-key",
			model: "gemini-2.0-flash",
			operations: mockOperations({ askVision }),
		});

		await tool.execute("call-10", { path: "img.png", prompt: "Describe", model: "gemini-2.5-pro" });

		expect(askVision).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-2.5-pro" }), undefined);
	});

	it("calls the Gemini REST API with the image payload and returns the answer", async () => {
		writeTinyPng(testDir);
		const fetchMock = vi.fn(
			async (_url: string, _init: RequestInit): Promise<Response> =>
				Response.json({
					candidates: [{ content: { parts: [{ text: "A red square." }] } }],
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const tool = createModlensTool(testDir, { apiKey: "test-key" });
		const result = await tool.execute("call-11", { path: "img.png", prompt: "Describe this image" });

		expect(getTextOutput(result)).toBe("A red square.");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toContain("models/gemini-2.5-flash:generateContent");
		expect(init.method).toBe("POST");
		const headers = init.headers as Record<string, string>;
		expect(headers["x-goog-api-key"]).toBe("test-key");
		expect(headers["Content-Type"]).toBe("application/json");
		const body = JSON.parse(String(init.body)) as {
			contents: [{ parts: [{ text: string }, { inline_data: { mime_type: string; data: string } }] }];
		};
		expect(body.contents[0].parts[0].text).toBe("Describe this image");
		expect(body.contents[0].parts[1].inline_data.mime_type).toBe("image/png");
		expect(body.contents[0].parts[1].inline_data.data.length).toBeGreaterThan(0);
	});

	it("throws with response detail on non-OK responses", async () => {
		writeTinyPng(testDir);
		const fetchMock = vi.fn(
			async (_url: string, _init: RequestInit): Promise<Response> =>
				new Response('{"error":"invalid api key"}', { status: 400 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		const tool = createModlensTool(testDir, { apiKey: "test-key" });

		await expect(tool.execute("call-12", { path: "img.png", prompt: "Describe" })).rejects.toThrow(
			/Gemini vision API error 400/,
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("throws when the vision API returns no text content", async () => {
		writeTinyPng(testDir);
		const fetchMock = vi.fn(
			async (_url: string, _init: RequestInit): Promise<Response> => Response.json({ candidates: [] }),
		);
		vi.stubGlobal("fetch", fetchMock);

		const tool = createModlensTool(testDir, { apiKey: "test-key" });

		await expect(tool.execute("call-13", { path: "img.png", prompt: "Describe" })).rejects.toThrow(
			/Gemini vision API returned no text content/,
		);
	});
});
