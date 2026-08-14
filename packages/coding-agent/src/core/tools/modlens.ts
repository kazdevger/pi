import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { constants } from "fs";
import { access as fsAccess, readFile as fsReadFile } from "fs/promises";
import { type Static, Type } from "typebox";
import { processImage } from "../../utils/image-process.ts";
import { detectSupportedImageMimeTypeFromFile } from "../../utils/mime.ts";
import { getExperimentalToolSampling } from "../experimental.ts";
import type { ToolDefinition } from "../extensions/types.ts";
import { resolveReadPathAsync } from "./path-utils.ts";
import type { ReadOperations } from "./read.ts";
import { getTextOutput, renderToolPath, replaceTabs, str } from "./render-utils.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

export const DEFAULT_MODLENS_MODEL = "gemini-2.5-flash";

export const modlensToolSystemPromptContribution = {
	snippet: "Analyze images with the Gemini vision API",
	guidelines: [
		"When the current model cannot see images, use modlens with a concrete prompt to get a text description of an image.",
		"modlens requires the GEMINI_API_KEY environment variable; if it is missing, tell the user to set it.",
	],
} as const;

const GEMINI_GENERATE_CONTENT_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";

const modlensSchema = Type.Object({
	path: Type.String({ description: "Path to the image file to analyze (relative or absolute)" }),
	prompt: Type.String({
		description:
			"Question or instruction describing what to extract or describe from the image. Be specific: ask for text content, UI layout, colors, objects, or whatever detail you need.",
	}),
	model: Type.Optional(Type.String({ description: `Gemini vision model to use. Default: ${DEFAULT_MODLENS_MODEL}` })),
});

export type ModlensToolInput = Static<typeof modlensSchema>;

/** Image bytes plus prompt, prepared for a vision API call. */
export interface ModlensVisionRequest {
	path: string;
	prompt: string;
	mimeType: string;
	/** Base64-encoded image data */
	data: string;
	model: string;
	apiKey: string;
}

/**
 * Pluggable operations for the modlens tool.
 * Override these to delegate file reading or vision calls (for example in tests).
 */
export interface ModlensOperations extends ReadOperations {
	/** Send image + prompt to the vision API and return the text answer */
	askVision: (request: ModlensVisionRequest, signal: AbortSignal | undefined) => Promise<string>;
}

export interface ModlensToolOptions {
	/** Gemini API key. Defaults to the GEMINI_API_KEY environment variable. */
	apiKey?: string;
	/** Gemini vision model. Default: gemini-2.5-flash */
	model?: string;
	/** Custom operations. Default: local filesystem + Gemini REST API */
	operations?: ModlensOperations;
}

interface GeminiPart {
	text?: string;
}

interface GeminiGenerateContentResponse {
	candidates?: { content?: { parts?: GeminiPart[] } }[];
}

async function askGeminiVision(request: ModlensVisionRequest, signal: AbortSignal | undefined): Promise<string> {
	const response = await fetch(GEMINI_GENERATE_CONTENT_URL.replace("{model}", encodeURIComponent(request.model)), {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"x-goog-api-key": request.apiKey,
		},
		body: JSON.stringify({
			contents: [
				{
					role: "user",
					parts: [{ text: request.prompt }, { inline_data: { mime_type: request.mimeType, data: request.data } }],
				},
			],
		}),
		signal,
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		const suffix = detail ? `: ${detail.slice(0, 300)}` : "";
		throw new Error(`Gemini vision API error ${response.status}${suffix}`);
	}
	const payload = (await response.json()) as GeminiGenerateContentResponse;
	const text = payload.candidates?.[0]?.content?.parts
		?.map((part) => part.text)
		.filter((part): part is string => part !== undefined)
		.join("\n");
	if (!text) {
		throw new Error("Gemini vision API returned no text content");
	}
	return text.trim();
}

const defaultModlensOperations: ModlensOperations = {
	readFile: (path) => fsReadFile(path),
	access: (path) => fsAccess(path, constants.R_OK),
	detectImageMimeType: detectSupportedImageMimeTypeFromFile,
	askVision: askGeminiVision,
};

export function createModlensToolDefinition(
	cwd: string,
	options?: ModlensToolOptions,
): ToolDefinition<typeof modlensSchema, undefined> {
	const model = options?.model ?? DEFAULT_MODLENS_MODEL;
	const ops = options?.operations ?? defaultModlensOperations;
	return {
		name: "modlens",
		label: "modlens",
		description: `Analyze an image file with the Gemini vision API and return a text description or answer. Use this as a vision substitute when the current model does not support image input, or for detailed visual analysis (UI screenshots, diagrams, photos, scanned text). Supports png, jpeg, webp, gif, and bmp files. Requires the GEMINI_API_KEY environment variable to be set (get a key at https://aistudio.google.com/apikey).`,
		promptSnippet: modlensToolSystemPromptContribution.snippet,
		promptGuidelines: [...modlensToolSystemPromptContribution.guidelines],
		parameters: modlensSchema,
		constrainedSampling: getExperimentalToolSampling(),
		async execute(
			_toolCallId,
			{ path, prompt, model: modelOverride },
			signal,
		): Promise<{ content: TextContent[]; details: undefined }> {
			const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY;
			if (!apiKey) {
				throw new Error(
					"GEMINI_API_KEY environment variable is not set. Set it to use the modlens tool (get a key at https://aistudio.google.com/apikey).",
				);
			}
			const absolutePath = await resolveReadPathAsync(path, cwd);
			await ops.access(absolutePath);
			const mimeType = ops.detectImageMimeType ? await ops.detectImageMimeType(absolutePath) : undefined;
			if (!mimeType) {
				throw new Error(`Not an image: ${path}. modlens can only analyze image files (png, jpeg, webp, gif, bmp).`);
			}
			const buffer = await ops.readFile(absolutePath);
			const processed = await processImage(buffer, mimeType, { autoResizeImages: true });
			if (!processed.ok) {
				throw new Error(`Could not process image: ${processed.message}`);
			}
			const answer = await ops.askVision(
				{
					path: absolutePath,
					prompt,
					mimeType: processed.mimeType,
					data: processed.data,
					model: modelOverride ?? model,
					apiKey,
				},
				signal,
			);
			return { content: [{ type: "text", text: answer }], details: undefined };
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const pathDisplay = renderToolPath(str(args.path) ?? "", theme, context.cwd);
			text.setText(`${theme.fg("toolTitle", theme.bold("modlens"))} ${pathDisplay}`);
			return text;
		},
		renderResult(result, options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			if (options.expanded || context.isError) {
				const output = getTextOutput(result, false);
				const renderedLines = output
					.split("\n")
					.map((line) => theme.fg("toolOutput", replaceTabs(line)))
					.join("\n");
				text.setText(`\n${renderedLines}`);
			}
			return text;
		},
	};
}

export function createModlensTool(cwd: string, options?: ModlensToolOptions): AgentTool<typeof modlensSchema> {
	return wrapToolDefinition(createModlensToolDefinition(cwd, options));
}
