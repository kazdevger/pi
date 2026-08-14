import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";
import {
	Editor,
	type EditorTheme,
	Key,
	matchesKey,
	Text,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";

export type PlannerMode = "plan" | "build";

/** Custom message type injected into the transcript while plan mode is active. */
export const PLANNER_CONTEXT_CUSTOM_TYPE = "planner-context";

export const PLANNER_MODE_PROMPT = `[PLANNER PLAN MODE]
You are in Plan Mode. Do NOT write, edit, or generate code, and do not modify any files.

Your job:
1. Explore and understand the codebase.
2. Before finalizing the plan, ask follow-up questions with the planner tool (action "ask") whenever requirements, scope, or preferences are ambiguous. Give at least 3 predefined options per question; a manual-input option is added automatically.
3. Present the final architecture plan as numbered steps under a "Plan:" header, then persist it with the planner tool (action "submit").
4. Use the planner tool with action "build" when the user approves the plan and implementation should begin.

Constraints:
- edit and write tools are disabled; bash is restricted to read-only commands.
- Describe architecture and steps — do not output implementation code.`;

const MANUAL_OPTION = "Type your own answer";

// Generic fallbacks used when the agent supplies fewer than 3 predefined options
const PAD_OPTIONS = [
	"Proceed — your recommended approach is fine",
	"Hold on — I need more detail before deciding",
	"Skip this question for now",
];

export interface AskOption {
	label: string;
	description?: string;
}

export interface AskQuestion {
	id: string;
	prompt: string;
	options: string[];
	optionDescriptions?: string[];
	multiple?: boolean;
}

interface NormalizedOption extends AskOption {
	manual: boolean;
}

export interface InterviewAnswer {
	id: string;
	prompt: string;
	answer: string;
	manual: boolean;
	option?: number;
	options?: number[];
}

const AskQuestionSchema = Type.Object({
	id: Type.Optional(Type.String({ description: "Optional stable identifier for the question" })),
	prompt: Type.String({ description: "The question to ask the user" }),
	options: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Predefined answer option labels. Provide at least 3; fewer are padded with generic defaults. A manual-input option is always appended as the last choice.",
		}),
	),
	optionDescriptions: Type.Optional(
		Type.Array(Type.String(), {
			description: "Optional descriptions aligned by index with options",
		}),
	),
	multiple: Type.Optional(
		Type.Boolean({
			description: "Allow multiple options to be checked with Space before submitting with Enter",
		}),
	),
});

const plannerSchema = Type.Object({
	action: Type.Union(
		[
			Type.Literal("get", { description: "Check the current planner mode" }),
			Type.Literal("plan", { description: "Switch to Plan Mode (planning architecture only, no code)" }),
			Type.Literal("build", {
				description: "Switch to Build Mode (full tool access) when the user approves a plan",
			}),
			Type.Literal("toggle", { description: "Flip between Plan Mode and Build Mode" }),
			Type.Literal("ask", {
				description:
					"Ask the user one or more follow-up questions in a terminal-style interview. Use whenever requirements, scope, or design decisions are ambiguous.",
			}),
			Type.Literal("submit", {
				description: "Persist the approved plan as a session entry so Build Mode can reference it",
			}),
		],
		{ description: "The planner action to perform" },
	),
	questions: Type.Optional(
		Type.Array(AskQuestionSchema, {
			description: 'Follow-up questions to ask the user, in order. Required for action "ask".',
		}),
	),
	plan: Type.Optional(
		Type.String({
			description:
				'The full plan text (markdown, numbered steps under a "Plan:" header). Required for action "submit".',
		}),
	),
});

export type PlannerToolInput = Static<typeof plannerSchema>;

export interface PlannerToolDetails {
	mode: PlannerMode;
	changed: boolean;
	cancelled?: boolean;
	answers?: InterviewAnswer[];
	questions?: AskQuestion[];
	plan?: string;
}

/**
 * Session operations the planner tool delegates to.
 * AgentSession wires these to its own plan-mode state, tool filtering, and
 * session-entry persistence. Standalone SDK usage falls back to in-memory defaults.
 */
export interface PlannerOperations {
	getMode(): PlannerMode;
	setMode(mode: PlannerMode): void;
	appendEntry(customType: string, data?: unknown): void;
}

export interface PlannerToolOptions {
	/** Session operations. Default: in-memory mode + no-op persistence */
	operations?: PlannerOperations;
}

function formatAnswers(answers: InterviewAnswer[]): string {
	return answers
		.map((a) => {
			const picked = a.manual
				? a.options?.length
					? `options ${a.options.join(", ")} + user typed`
					: "user typed"
				: a.options?.length
					? `options ${a.options.join(", ")}`
					: `option ${a.option ?? "?"}`;
			return `Q: ${a.prompt}\nAnswer (${picked}): ${a.answer}`;
		})
		.join("\n\n");
}

function normalizeOptions(question: AskQuestion): NormalizedOption[] {
	const options: NormalizedOption[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < question.options.length; i++) {
		const label = question.options[i];
		if (!label || seen.has(label)) continue;
		seen.add(label);
		options.push({ label, description: question.optionDescriptions?.[i], manual: false });
	}
	for (const pad of PAD_OPTIONS) {
		if (options.length >= 3) break;
		if (!seen.has(pad)) {
			seen.add(pad);
			options.push({ label: pad, manual: false });
		}
	}
	options.push({ label: MANUAL_OPTION, manual: true });
	return options;
}

/** Full-screen interview panel: black background, numbered options, spaced rows. */
async function runInterviewCustom(
	questions: AskQuestion[],
	ctx: ExtensionContext,
): Promise<{ cancelled: boolean; answers: InterviewAnswer[] }> {
	return ctx.ui.custom<{ cancelled: boolean; answers: InterviewAnswer[] }>((tui, theme, _kb, done) => {
		const PAD_X = 2;
		const blackBg = theme.getColorMode() === "truecolor" ? "\x1b[48;2;0;0;0m" : "\x1b[48;5;0m";
		let questionIndex = 0;
		let optionIndex = 0;
		let inputMode = false;
		let selected = new Set<number>();
		const answers: InterviewAnswer[] = [];
		let cached: string[] | undefined;
		let cachedWidth = 0;

		const editorTheme: EditorTheme = {
			borderColor: (s) => theme.fg("accent", s),
			selectList: {
				selectedPrefix: (s) => theme.fg("accent", s),
				selectedText: (s) => theme.fg("accent", s),
				description: (s) => theme.fg("muted", s),
				scrollInfo: (s) => theme.fg("dim", s),
				noMatch: (s) => theme.fg("warning", s),
			},
		};
		const editor = new Editor(tui, editorTheme);

		function currentOptions(): NormalizedOption[] {
			return normalizeOptions(questions[questionIndex]);
		}

		function blackLine(line: string, width: number): string {
			return `${blackBg + line + " ".repeat(Math.max(0, width - visibleWidth(line)))}\x1b[49m`;
		}

		function refresh(): void {
			cached = undefined;
			tui.requestRender();
		}

		function submit(cancelled: boolean): void {
			done({ cancelled, answers: [...answers] });
		}

		function advance(): void {
			if (questionIndex < questions.length - 1) {
				questionIndex++;
				optionIndex = 0;
				selected = new Set<number>();
				refresh();
			} else {
				submit(false);
			}
		}

		function chooseSingle(index: number): void {
			const q = questions[questionIndex];
			const opt = currentOptions()[index];
			if (!opt) return;
			if (opt.manual) {
				inputMode = true;
				editor.setText("");
				refresh();
				return;
			}
			answers.push({
				id: q.id,
				prompt: q.prompt,
				answer: opt.label,
				manual: false,
				option: index + 1,
			});
			advance();
		}

		function submitMultiple(manualAnswer?: string): void {
			const q = questions[questionIndex];
			const opts = currentOptions();
			const indices = [...selected].sort((a, b) => a - b);
			const chosen = indices.map((index) => opts[index].label);
			if (manualAnswer !== undefined) chosen.push(manualAnswer);
			answers.push({
				id: q.id,
				prompt: q.prompt,
				answer: chosen.join(", ") || "(no response)",
				manual: manualAnswer !== undefined,
				options: indices.map((index) => index + 1),
			});
			advance();
		}

		editor.onSubmit = (value) => {
			const q = questions[questionIndex];
			const answer = value.trim() || "(no response)";
			inputMode = false;
			editor.setText("");
			if (q.multiple) submitMultiple(answer);
			else {
				answers.push({ id: q.id, prompt: q.prompt, answer, manual: true });
				advance();
			}
		};

		function handleInput(data: string): void {
			if (inputMode) {
				if (matchesKey(data, Key.escape)) {
					inputMode = false;
					editor.setText("");
					refresh();
				} else {
					editor.handleInput(data);
					refresh();
				}
				return;
			}
			const q = questions[questionIndex];
			const opts = currentOptions();
			if (/^[1-9]$/.test(data)) {
				const n = parseInt(data, 10);
				if (n >= 1 && n <= opts.length) {
					const idx = n - 1;
					if (q.multiple) {
						if (opts[idx].manual) {
							inputMode = true;
							editor.setText("");
						} else if (selected.has(idx)) selected.delete(idx);
						else selected.add(idx);
					} else {
						chooseSingle(idx);
					}
					refresh();
					return;
				}
			}
			if (matchesKey(data, Key.up)) {
				optionIndex = Math.max(0, optionIndex - 1);
				refresh();
				return;
			}
			if (matchesKey(data, Key.down)) {
				optionIndex = Math.min(opts.length - 1, optionIndex + 1);
				refresh();
				return;
			}
			if (q.multiple && matchesKey(data, Key.space)) {
				if (opts[optionIndex].manual) {
					inputMode = true;
					editor.setText("");
				} else if (selected.has(optionIndex)) selected.delete(optionIndex);
				else selected.add(optionIndex);
				refresh();
				return;
			}
			if (matchesKey(data, Key.enter)) {
				if (q.multiple) {
					if (opts[optionIndex].manual) {
						inputMode = true;
						editor.setText("");
						refresh();
					} else submitMultiple();
				} else chooseSingle(optionIndex);
				return;
			}
			if (matchesKey(data, Key.escape)) submit(true);
		}

		function render(width: number): string[] {
			if (cached && cachedWidth === width) return cached;
			const innerWidth = Math.max(1, width - PAD_X * 2);
			const lines: string[] = [];
			const add = (text: string) => {
				for (const l of wrapTextWithAnsi(text, innerWidth)) lines.push(l);
			};
			const q = questions[questionIndex];
			const opts = currentOptions();

			add(theme.fg("text", q.prompt));
			if (q.multiple) add(theme.fg("muted", "Select all that apply — Space toggles, Enter submits."));
			lines.push("");
			for (let i = 0; i < opts.length; i++) {
				const option = opts[i];
				const focused = i === optionIndex;
				const checked = q.multiple && selected.has(i);
				const marker = q.multiple ? (checked ? theme.fg("success", "☑ ") : theme.fg("dim", "☐ ")) : "  ";
				const num = theme.fg(focused ? "accent" : "muted", `${i + 1}. `);
				const label = theme.fg(focused ? "accent" : "text", focused ? theme.bold(option.label) : option.label);
				add(marker + num + label);
				if (option.description) {
					const indent = " ".repeat((q.multiple ? 2 : 0) + `${i + 1}. `.length);
					add(indent + theme.fg("muted", option.description));
				}
			}
			if (inputMode) {
				lines.push("");
				add(theme.fg("muted", "Your answer:"));
				for (const line of editor.render(Math.max(1, innerWidth - 2))) lines.push(`  ${line}`);
				lines.push("");
				add(theme.fg("dim", "Enter submit  Esc cancel"));
			} else {
				lines.push("");
				add(
					theme.fg(
						"dim",
						q.multiple
							? "↑↓ select  space toggle  enter submit  esc dismiss"
							: "↑↓ select  enter submit  esc dismiss",
					),
				);
			}

			const out: string[] = [blackLine("", width)];
			for (const line of lines) out.push(blackLine(" ".repeat(PAD_X) + line, width));
			out.push(blackLine("", width));

			cached = out;
			cachedWidth = width;
			return out;
		}

		return {
			render,
			invalidate: () => {
				cached = undefined;
			},
			handleInput,
		};
	});
}

async function runInterview(
	questions: AskQuestion[],
	ctx: ExtensionContext,
): Promise<{ cancelled: boolean; answers: InterviewAnswer[] }> {
	if (ctx.mode === "tui") {
		return runInterviewCustom(questions, ctx);
	}
	// RPC has no custom TUI, so emulate multi-select with one confirmation per option.
	const answers: InterviewAnswer[] = [];
	for (const question of questions) {
		const options = normalizeOptions(question);
		if (question.multiple) {
			const selected: NormalizedOption[] = [];
			for (const option of options) {
				if (option.manual) continue;
				const checked = await ctx.ui.confirm(question.prompt, `Select "${option.label}"?`);
				if (checked) selected.push(option);
			}
			const manual = await ctx.ui.confirm(question.prompt, `Select "${MANUAL_OPTION}"?`);
			let manualAnswer: string | undefined;
			if (manual) {
				const typed = await ctx.ui.input(question.prompt, "Type your own answer");
				if (typed === undefined) return { cancelled: true, answers };
				manualAnswer = typed.trim() || "(no response)";
			}
			const labels = selected.map((option) => option.label);
			if (manualAnswer !== undefined) labels.push(manualAnswer);
			answers.push({
				id: question.id,
				prompt: question.prompt,
				answer: labels.join(", ") || "(no response)",
				manual: manualAnswer !== undefined,
				options: selected.map((option) => options.indexOf(option) + 1),
			});
			continue;
		}

		const choice = await ctx.ui.select(
			question.prompt,
			options.map((option) => option.label),
		);
		if (choice === undefined) return { cancelled: true, answers };
		const choiceIndex = options.findIndex((option) => option.label === choice);
		if (options[choiceIndex]?.manual) {
			const typed = await ctx.ui.input(question.prompt, "Type your own answer");
			if (typed === undefined) return { cancelled: true, answers };
			answers.push({
				id: question.id,
				prompt: question.prompt,
				answer: typed.trim() || "(no response)",
				manual: true,
			});
		} else {
			answers.push({
				id: question.id,
				prompt: question.prompt,
				answer: choice,
				manual: false,
				option: choiceIndex + 1,
			});
		}
	}
	return { cancelled: false, answers };
}

function createDefaultPlannerOperations(): PlannerOperations {
	let mode: PlannerMode = "build";
	return {
		getMode: () => mode,
		setMode: (next) => {
			mode = next;
		},
		appendEntry: () => {},
	};
}

export function createPlannerToolDefinition(
	_cwd: string,
	options?: PlannerToolOptions,
): ToolDefinition<typeof plannerSchema, PlannerToolDetails> {
	const operations = options?.operations ?? createDefaultPlannerOperations();

	return {
		name: "planner",
		label: "Planner",
		description:
			'Plan Mode vs Build Mode management, clarification interviews, and plan submission. Use action "plan" when starting architecture work (no code generation), action "ask" whenever requirements, scope, or design decisions are ambiguous — in Plan Mode before finalizing the plan, and in Build Mode before implementing anything unclear — and action "submit" to persist the approved plan. Action "build" restores full tool access when the user approves a plan.',
		promptSnippet:
			"Switch plan/build mode, ask structured follow-up questions (≥3 options + manual input), and submit plans",
		promptGuidelines: [
			'Use planner action "plan" when starting architecture work and action "build" when the user approves a plan and implementation should begin.',
			'Use planner action "ask" whenever requirements, scope, or design decisions are ambiguous — in Plan Mode before finalizing the plan, and in Build Mode before implementing anything unclear. Provide at least 3 meaningful predefined options per question; a manual-input option is added automatically.',
			'Set multiple=true in planner action "ask" when more than one answer may be correct; the user can move with arrows, toggle with Space, and submit with Enter.',
			'Use planner action "submit" to persist the approved plan as a session entry so Build Mode can reference it after resume.',
			'Use planner action "get" to check the current mode when a plan/build instruction conflicts with observed tool availability.',
		],
		parameters: plannerSchema,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const previous = operations.getMode();
			const { action } = params;

			if (action === "get") {
				return {
					content: [
						{
							type: "text",
							text: `Planner mode: ${previous}. ${
								previous === "plan"
									? 'Plan mode: do NOT generate code — explore, interview with planner action "ask", and present a numbered Plan:.'
									: 'Build mode: full tool access. You may still use planner action "ask" for follow-up questions.'
							}`,
						},
					],
					details: { mode: previous, changed: false },
				};
			}

			if (action === "ask") {
				const questions: AskQuestion[] = (params.questions ?? []).map((q, i) => ({
					id: q.id ?? `q${i + 1}`,
					prompt: q.prompt,
					options: q.options ?? [],
					optionDescriptions: q.optionDescriptions ?? [],
					multiple: q.multiple ?? false,
				}));
				if (questions.length === 0) {
					return {
						content: [{ type: "text", text: 'Error: action "ask" requires at least one question.' }],
						details: { mode: previous, changed: false, cancelled: true },
					};
				}
				if (!ctx?.hasUI) {
					const text = questions
						.map((q) => `Q: ${q.prompt}\nOptions: ${q.options.join(" | ") || "(open question)"}`)
						.join("\n\n");
					return {
						content: [
							{
								type: "text",
								text: `No interactive UI available. Ask the user these follow-up questions as plain text and wait for their answer:\n\n${text}`,
							},
						],
						details: { mode: previous, changed: false, cancelled: true, questions },
					};
				}

				const result = await runInterview(questions, ctx);
				if (result.answers.length > 0) {
					operations.appendEntry("planner-answers", result.answers);
				}
				if (result.cancelled) {
					const partial = result.answers.length > 0;
					return {
						content: [
							{
								type: "text",
								text: `Interview cancelled by user${partial ? ` — answers so far:\n${formatAnswers(result.answers)}` : "."}`,
							},
						],
						details: { mode: previous, changed: false, cancelled: true, answers: result.answers, questions },
					};
				}

				return {
					content: [{ type: "text", text: formatAnswers(result.answers) }],
					details: { mode: previous, changed: false, answers: result.answers, questions },
				};
			}

			if (action === "submit") {
				const plan = params.plan?.trim();
				if (!plan) {
					return {
						content: [{ type: "text", text: 'Error: action "submit" requires the plan text.' }],
						details: { mode: previous, changed: false },
					};
				}
				operations.appendEntry("planner-plan", { plan, timestamp: Date.now() });
				return {
					content: [
						{
							type: "text",
							text: `Plan submitted and persisted as a session entry (survives /resume).\n\n${plan}`,
						},
					],
					details: { mode: previous, changed: false, plan },
				};
			}

			// Mode actions: plan / build / toggle
			const next: PlannerMode = action === "toggle" ? (previous === "plan" ? "build" : "plan") : action;
			const changed = next !== previous;
			if (changed) {
				operations.setMode(next);
				ctx?.ui.setStatus(
					"planner",
					next === "plan" ? ctx.ui.theme.fg("warning", "Agent: Plan") : ctx.ui.theme.fg("success", "Agent: Build"),
				);
			}
			return {
				content: [
					{
						type: "text",
						text: `Planner mode: ${next}${changed ? ` (was ${previous})` : ""}. ${
							next === "plan"
								? 'Plan mode: do NOT generate code — explore, interview with planner action "ask", and present a numbered Plan:.'
								: 'Build mode: full tool access. You may still use planner action "ask" for follow-up questions.'
						}`,
					},
				],
				details: { mode: next, changed },
			};
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			const action = typeof args?.action === "string" ? args.action : "?";
			text.setText(`${theme.fg("toolTitle", theme.bold("planner"))} ${action}`);
			return text;
		},
		renderResult(result, options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			if (!options.expanded || context.isError) return text;
			const content = result.content.filter((c): c is TextContent => c.type === "text");
			const body = content.map((c) => c.text).join("\n");
			if (!body) return text;
			const renderedLines = body
				.split("\n")
				.map((line) => theme.fg("toolOutput", line))
				.join("\n");
			text.setText(`\n${renderedLines}`);
			return text;
		},
	};
}

export function createPlannerTool(cwd: string, options?: PlannerToolOptions): AgentTool<typeof plannerSchema> {
	return wrapToolDefinition(createPlannerToolDefinition(cwd, options));
}
