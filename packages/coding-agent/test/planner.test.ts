import { describe, expect, it, vi } from "vitest";
import {
	allToolNames,
	createAllTools,
	createPlannerTool,
	createTool,
	createToolDefinition,
} from "../src/core/tools/index.ts";
import type { InterviewAnswer, PlannerMode, PlannerOperations, PlannerToolDetails } from "../src/index.ts";
import { createPlannerToolDefinition } from "../src/index.ts";

function getTextOutput(result: { content: { type: string; text?: string }[] }): string {
	return (
		result.content
			?.filter((c) => c.type === "text")
			.map((c) => c.text ?? "")
			.join("\n") || ""
	);
}

function createFakeCtx(
	overrides: { hasUI?: boolean; mode?: "tui" | "rpc" | "print"; selectChoice?: string; theme?: unknown } = {},
) {
	const ui = {
		select: vi.fn(async () => overrides.selectChoice),
		confirm: vi.fn(async () => false),
		input: vi.fn(async () => undefined),
		setStatus: vi.fn(),
		theme: overrides.theme ?? { fg: (_name: string, text: string) => text },
		custom: vi.fn(),
	};
	return {
		mode: overrides.mode ?? "rpc",
		hasUI: overrides.hasUI ?? true,
		ui,
	} as never;
}

function createFakeOperations(initialMode: PlannerMode = "build") {
	let mode: PlannerMode = initialMode;
	const setMode = vi.fn((next: PlannerMode) => {
		mode = next;
	});
	const entries: { customType: string; data?: unknown }[] = [];
	return {
		operations: {
			getMode: () => mode,
			setMode,
			appendEntry: vi.fn((customType: string, data?: unknown) => {
				entries.push({ customType, data });
			}),
		} satisfies PlannerOperations,
		getMode: () => mode,
		setMode,
		entries,
	};
}

describe("planner tool", () => {
	it("is registered in the core tool registry", () => {
		expect(allToolNames.has("planner")).toBe(true);
		expect(createAllTools(process.cwd()).planner.name).toBe("planner");
		expect(createTool("planner", process.cwd()).name).toBe("planner");
		expect(createToolDefinition("planner", process.cwd()).name).toBe("planner");
	});

	it("returns the current mode for action get", async () => {
		const tool = createPlannerTool(process.cwd());
		const result = await tool.execute("id", { action: "get" });
		expect(getTextOutput(result)).toContain("Planner mode: build");
		const details = result.details as PlannerToolDetails;
		expect(details.mode).toBe("build");
		expect(details.changed).toBe(false);
	});

	it("switches to plan mode and persists via operations", async () => {
		const fake = createFakeOperations("build");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const result = await tool.execute("id", { action: "plan" });
		const details = result.details as PlannerToolDetails;
		expect(details.mode).toBe("plan");
		expect(details.changed).toBe(true);
		expect(fake.setMode).toHaveBeenCalledWith("plan");
		expect(getTextOutput(result)).toContain("Plan mode");
	});

	it("switches to build mode with action build", async () => {
		const fake = createFakeOperations("plan");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const result = await tool.execute("id", { action: "build" });
		const details = result.details as PlannerToolDetails;
		expect(details.mode).toBe("build");
		expect(details.changed).toBe(true);
		expect(fake.setMode).toHaveBeenCalledWith("build");
	});

	it("toggles between modes", async () => {
		const fake = createFakeOperations("build");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const first = await tool.execute("id", { action: "toggle" });
		expect((first.details as PlannerToolDetails).mode).toBe("plan");
		const second = await tool.execute("id", { action: "toggle" });
		expect((second.details as PlannerToolDetails).mode).toBe("build");
	});

	it("does not report changed when mode is unchanged", async () => {
		const fake = createFakeOperations("plan");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const result = await tool.execute("id", { action: "plan" });
		const details = result.details as PlannerToolDetails;
		expect(details.changed).toBe(false);
		expect(fake.setMode).not.toHaveBeenCalled();
	});

	it("asks questions through the RPC dialog fallback", async () => {
		const fake = createFakeOperations("build");
		const definition = createPlannerToolDefinition(process.cwd(), { operations: fake.operations });
		const ctx = createFakeCtx({ mode: "rpc", selectChoice: "Option A" });
		const result = await definition.execute(
			"id",
			{ action: "ask", questions: [{ prompt: "Which approach?", options: ["Option A", "Option B", "Option C"] }] },
			undefined,
			undefined,
			ctx,
		);
		const text = getTextOutput(result);
		expect(text).toContain("Q: Which approach?");
		expect(text).toContain("Option A");
		const details = result.details as PlannerToolDetails;
		expect(details.answers?.[0]?.answer).toBe("Option A");
		// Answers are persisted as session entries
		expect(fake.operations.appendEntry).toHaveBeenCalledWith("planner-answers", expect.any(Array));
	});

	it("pads fewer than 3 options with generic defaults", async () => {
		const fake = createFakeOperations("build");
		const definition = createPlannerToolDefinition(process.cwd(), { operations: fake.operations });
		const ctx = createFakeCtx({ mode: "rpc", selectChoice: "Proceed — your recommended approach is fine" });
		const result = await definition.execute(
			"id",
			{ action: "ask", questions: [{ prompt: "Proceed?", options: ["Yes"] }] },
			undefined,
			undefined,
			ctx,
		);
		const details = result.details as PlannerToolDetails;
		expect(details.answers?.[0]?.answer).toBe("Proceed — your recommended approach is fine");
	});

	it("falls back to plain text when no interactive UI is available", async () => {
		const fake = createFakeOperations("build");
		const definition = createPlannerToolDefinition(process.cwd(), { operations: fake.operations });
		const ctx = createFakeCtx({ hasUI: false });
		const result = await definition.execute(
			"id",
			{ action: "ask", questions: [{ prompt: "Which approach?", options: ["A", "B", "C"] }] },
			undefined,
			undefined,
			ctx,
		);
		const text = getTextOutput(result);
		expect(text).toContain("No interactive UI available");
		expect(text).toContain("Which approach?");
		const details = result.details as PlannerToolDetails;
		expect(details.cancelled).toBe(true);
	});

	it("submits and persists the plan", async () => {
		const fake = createFakeOperations("plan");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const plan = "Plan:\n1. Explore\n2. Implement";
		const result = await tool.execute("id", { action: "submit", plan });
		expect(getTextOutput(result)).toContain("Plan submitted");
		expect(fake.operations.appendEntry).toHaveBeenCalledWith("planner-plan", {
			plan,
			timestamp: expect.any(Number),
		});
		const details = result.details as PlannerToolDetails;
		expect(details.plan).toBe(plan);
	});

	it("rejects submit without a plan", async () => {
		const fake = createFakeOperations("plan");
		const tool = createPlannerTool(process.cwd(), { operations: fake.operations });
		const result = await tool.execute("id", { action: "submit" });
		expect(getTextOutput(result)).toContain("requires the plan text");
		expect(fake.operations.appendEntry).not.toHaveBeenCalled();
	});

	it("rejects ask without questions", async () => {
		const definition = createPlannerToolDefinition(process.cwd());
		const ctx = createFakeCtx({ mode: "rpc" });
		const result = await definition.execute("id", { action: "ask" }, undefined, undefined, ctx);
		expect(getTextOutput(result)).toContain("requires at least one question");
	});

	it("returns structured answers with manual input via RPC", async () => {
		const fake = createFakeOperations("build");
		const definition = createPlannerToolDefinition(process.cwd(), { operations: fake.operations });
		const ctx = createFakeCtx({ mode: "rpc", selectChoice: "Type your own answer" });
		(ctx as { ui: { input: ReturnType<typeof vi.fn> } }).ui.input.mockResolvedValue("Custom answer");
		const result = await definition.execute(
			"id",
			{ action: "ask", questions: [{ prompt: "What is your approach?", options: ["A", "B", "C"] }] },
			undefined,
			undefined,
			ctx,
		);
		const details = result.details as PlannerToolDetails;
		const answer = details.answers?.[0] as InterviewAnswer | undefined;
		expect(answer?.answer).toBe("Custom answer");
		expect(answer?.manual).toBe(true);
	});
});
