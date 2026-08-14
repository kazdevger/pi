import { mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/utils/image-resize.js", () => ({
	resizeImage: vi.fn(),
	formatDimensionNote: vi.fn(() => undefined),
}));

import { createModlensTool } from "../src/index.ts";
import { resizeImage } from "../src/utils/image-resize.ts";

const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

describe("modlens tool resize failure", () => {
	let testDir: string;

	beforeEach(() => {
		testDir = join(tmpdir(), `coding-agent-modlens-resize-test-${Date.now()}`);
		mkdirSync(testDir, { recursive: true });
		vi.mocked(resizeImage).mockReset();
		vi.mocked(resizeImage).mockResolvedValue(null);
		vi.stubEnv("GEMINI_API_KEY", "");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		rmSync(testDir, { recursive: true, force: true });
	});

	it("rejects when the image cannot be resized below the inline size limit", async () => {
		const imagePath = join(testDir, "img.png");
		writeFileSync(imagePath, TINY_PNG);

		const tool = createModlensTool(testDir, { apiKey: "test-key" });

		await expect(tool.execute("call-resize-1", { path: imagePath, prompt: "Describe" })).rejects.toThrow(
			/Could not process image/,
		);
	});
});
