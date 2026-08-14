import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./harness.ts";

/**
 * Planner tool integration: plan/build mode switching via the LLM, enforcement
 * (unsafe bash blocked, edit/write removed) for the main agent, subagent
 * exemption via PI_SUBAGENT_DEPTH, and mode persistence across resume.
 */
describe("planner plan mode enforcement", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	function getActiveToolNames(harness: Harness): string[] {
		return harness.session.getActiveToolNames();
	}

	it("switches to plan mode via the planner tool and removes edit/write", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("planner", { action: "plan" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Plan mode active."),
		]);

		await harness.session.prompt("start planning");

		expect(harness.session.getPlannerMode()).toBe("plan");
		const active = getActiveToolNames(harness);
		expect(active).not.toContain("edit");
		expect(active).not.toContain("write");
		expect(active).toContain("planner");
		expect(active).toContain("read");
		expect(active).toContain("bash");
	});

	it("blocks unsafe bash in plan mode for the main agent", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		harness.session.setPlannerMode("plan");

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf /tmp/x" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("run it");

		const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
		expect(toolResults.length).toBe(1);
		const text = JSON.stringify(toolResults[0]);
		expect(text).toContain("Planner plan mode: command blocked");
	});

	it("allows safe bash in plan mode", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		harness.session.setPlannerMode("plan");

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "ls -la" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("list files");

		const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
		expect(toolResults.length).toBe(1);
		const text = JSON.stringify(toolResults[0]);
		expect(text).not.toContain("Planner plan mode: command blocked");
	});

	it("exempts subagent processes from plan mode enforcement", async () => {
		process.env.PI_SUBAGENT_DEPTH = "1";
		try {
			const harness = await createHarness();
			harnesses.push(harness);

			// Subagent starts in build mode even if the parent session was in plan mode
			expect(harness.session.getPlannerMode()).toBe("build");

			harness.session.setPlannerMode("plan");

			// Tool removal is skipped for subagents
			const active = getActiveToolNames(harness);
			expect(active).toContain("edit");
			expect(active).toContain("write");

			// Unsafe bash is not blocked for subagents
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf /tmp/x" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("run it");

			const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
			expect(toolResults.length).toBe(1);
			const text = JSON.stringify(toolResults[0]);
			expect(text).not.toContain("Planner plan mode: command blocked");
		} finally {
			delete process.env.PI_SUBAGENT_DEPTH;
		}
	});

	it("persists planner mode across resume", async () => {
		const harness = await createHarness();
		harnesses.push(harness);

		harness.session.setPlannerMode("plan");
		expect(harness.session.getPlannerMode()).toBe("plan");
		expect(harness.session.getActiveToolNames()).not.toContain("edit");

		// Simulate resume: a fresh session over the same session manager restores the mode
		const resumed = await createHarness({ sessionManager: harness.sessionManager });
		harnesses.push(resumed);

		expect(resumed.session.getPlannerMode()).toBe("plan");
		expect(resumed.session.getActiveToolNames()).not.toContain("edit");
		expect(resumed.session.getActiveToolNames()).not.toContain("write");

		// And switching back to build restores the full tool set
		resumed.session.setPlannerMode("build");
		expect(resumed.session.getActiveToolNames()).toContain("edit");
		expect(resumed.session.getActiveToolNames()).toContain("write");
	});
});
