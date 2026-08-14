import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type SubmitContext = {
	defaultEditor: { onSubmit?: (text: string, images?: unknown[]) => void };
	editor: {
		addToHistory?: (text: string) => void;
		setText: (text: string) => void;
		addImage?: (attachment: unknown) => void;
	};
	session: {
		isCompacting: boolean;
		isStreaming: boolean;
		isBashRunning: boolean;
		prompt: (text: string, options?: unknown) => Promise<void>;
	};
	flushPendingBashComponents: () => void;
	isExtensionCommand?: (text: string) => boolean;
	isKnownSlashCommand?: (text: string) => boolean;
	queueCompactionMessage?: (text: string, mode: string) => void;
	handleModelCommand?: (searchTerm: string | undefined) => Promise<void>;
	showSettingsSelector?: () => void;
	showStatus?: (message: string) => void;
	showWarning?: (message: string) => void;
	onInputCallback?: (text: string, images?: unknown[]) => void;
	pendingUserInputs: Array<{ text: string; images?: unknown[] }>;
	compactionQueuedMessages: Array<{ text: string; mode: string }>;
	updatePendingMessagesDisplay?: () => void;
};

type InputContext = {
	onInputCallback?: (text: string, images?: unknown[]) => void;
	pendingUserInputs: Array<{ text: string; images?: unknown[] }>;
};

type StartupSubmitContext = {
	editor: { setText: (text: string) => void; addImage?: (attachment: unknown) => void };
	showStatus: (message: string) => void;
};

type EditorSwapContext = {
	editor: { getImages?: () => unknown[] };
	showStatus: (message: string) => void;
};

type InteractiveModePrivate = {
	handleStartupSubmit(this: StartupSubmitContext, text: string, images?: unknown[]): void;
	setupEditorSubmitHandler(this: SubmitContext): void;
	getUserInput(this: InputContext): Promise<string>;
	getUserMessageText(message: { role: string; content: unknown }): string;
	setCustomEditorComponent(this: EditorSwapContext, factory: unknown): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrivate;

function createSubmitContext(): SubmitContext {
	const context: SubmitContext = {
		defaultEditor: {},
		editor: {
			addToHistory: vi.fn(),
			setText: vi.fn(),
			addImage: vi.fn(),
		},
		session: {
			isCompacting: false,
			isStreaming: false,
			isBashRunning: false,
			prompt: vi.fn(async () => {}),
		},
		flushPendingBashComponents: vi.fn(),
		isExtensionCommand: () => false,
		handleModelCommand: vi.fn(async () => {}),
		// Stub mirroring the real handler: exact-match `/settings`, arg-taking
		// commands like `/model ...`, and nothing else.
		isKnownSlashCommand: (text: string) => text === "/settings" || text.startsWith("/model"),
		showSettingsSelector: vi.fn(),
		showStatus: vi.fn(),
		showWarning: vi.fn(),
		pendingUserInputs: [],
		compactionQueuedMessages: [],
		updatePendingMessagesDisplay: vi.fn(),
	};
	// Wire the compaction queue stub used by the submit handler.
	context.queueCompactionMessage = (text, mode) => {
		context.compactionQueuedMessages.push({ text, mode });
		context.editor.addToHistory?.(text);
		context.editor.setText("");
	};
	return context;
}

describe("InteractiveMode startup input", () => {
	it("restores a prompt submitted while managed-tool setup is running", () => {
		const context: StartupSubmitContext = {
			editor: { setText: vi.fn() },
			showStatus: vi.fn(),
		};

		interactiveModePrototype.handleStartupSubmit.call(context, "early prompt");

		expect(context.editor.setText).toHaveBeenCalledWith("early prompt");
		expect(context.showStatus).toHaveBeenCalledWith("Startup is still in progress");
	});

	it("queues a normal prompt submitted before the input callback is installed", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.(" early prompt ");

		expect(context.pendingUserInputs).toEqual([{ text: "early prompt", images: undefined }]);
		expect(context.flushPendingBashComponents).toHaveBeenCalledTimes(1);
		expect(context.editor.addToHistory).toHaveBeenCalledWith("early prompt");
	});

	it("returns queued startup input before installing a new input callback", async () => {
		const context: InputContext = {
			pendingUserInputs: [{ text: "queued prompt" }],
		};

		await expect(interactiveModePrototype.getUserInput.call(context)).resolves.toBe("queued prompt");
		expect(context.onInputCallback).toBeUndefined();
		expect(context.pendingUserInputs).toEqual([]);
	});

	it("queues an image-only prompt with empty text", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("", [
			{ bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 },
		]);

		expect(context.pendingUserInputs).toEqual([
			{
				text: "",
				images: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
			},
		]);
	});

	it("restores the draft when images are submitted during compaction", async () => {
		const context = createSubmitContext();
		context.session.isCompacting = true;
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("check this", [attachment]);

		// The draft is restored to the editor, not queued or lost.
		expect(context.editor.setText).toHaveBeenCalledWith("check this");
		expect(context.editor.addImage).toHaveBeenCalledWith(attachment);
		expect(context.showStatus).toHaveBeenCalledWith("Images cannot be queued while compaction is in progress");
		expect(context.pendingUserInputs).toEqual([]);
		expect(context.editor.addToHistory).not.toHaveBeenCalled();
	});

	it("queues text-only prompts during compaction as before", async () => {
		const context = createSubmitContext();
		context.session.isCompacting = true;
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("plain text");

		expect(context.pendingUserInputs).toEqual([]);
		expect(context.compactionQueuedMessages).toEqual([{ text: "plain text", mode: "steer" }]);
		expect(context.editor.setText).toHaveBeenCalledWith("");
	});

	it("re-attaches images when a startup submit carries attachments", () => {
		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		const context: StartupSubmitContext = {
			editor: { setText: vi.fn(), addImage: vi.fn() },
			showStatus: vi.fn(),
		};

		interactiveModePrototype.handleStartupSubmit.call(context, "early prompt", [attachment]);

		expect(context.editor.setText).toHaveBeenCalledWith("early prompt");
		expect(context.editor.addImage).toHaveBeenCalledWith(attachment);
		expect(context.showStatus).toHaveBeenCalledWith("Startup is still in progress");
	});

	it("refuses to swap editors while images are attached", () => {
		const context: EditorSwapContext = {
			editor: {
				getImages: () => [{ bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 }],
			},
			showStatus: vi.fn(),
		};
		let factoryCalled = false;

		interactiveModePrototype.setCustomEditorComponent.call(context, () => {
			factoryCalled = true;
			return {};
		});

		expect(context.showStatus).toHaveBeenCalledWith("Remove attached images before switching editors");
		expect(factoryCalled).toBe(false);
	});

	it("warns and drops images for known slash commands", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("/settings", [attachment]);

		expect(context.showStatus).toHaveBeenCalledWith("Attached images are ignored for slash/bash commands");
		expect(context.showSettingsSelector).toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});

	it("does not warn for unknown slash text and keeps its images", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("/unknownthing", [attachment]);

		expect(context.showStatus).not.toHaveBeenCalledWith("Attached images are ignored for slash/bash commands");
		expect(context.pendingUserInputs).toEqual([
			{
				text: "/unknownthing",
				images: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
			},
		]);
	});

	it("does not warn for exact-match commands with arguments (they fall through)", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("/settings foo", [attachment]);

		expect(context.showStatus).not.toHaveBeenCalledWith("Attached images are ignored for slash/bash commands");
		expect(context.pendingUserInputs).toEqual([
			{
				text: "/settings foo",
				images: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
			},
		]);
	});

	it("does not warn for a bare ! with no command", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("!", [attachment]);

		expect(context.showStatus).not.toHaveBeenCalledWith("Attached images are ignored for slash/bash commands");
		expect(context.pendingUserInputs).toEqual([
			{
				text: "!",
				images: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
			},
		]);
	});

	it("warns for arg-taking commands like /model with images", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("/model gpt-4", [attachment]);

		expect(context.showStatus).toHaveBeenCalledWith("Attached images are ignored for slash/bash commands");
	});

	describe("isKnownSlashCommand", () => {
		const prototype = InteractiveMode.prototype as unknown as {
			isKnownSlashCommand(this: { isExtensionCommand: (text: string) => boolean }, text: string): boolean;
		};
		const noExtensions = { isExtensionCommand: () => false };

		it("matches exact-match commands without arguments", () => {
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/settings")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/quit")).toBe(true);
		});

		it("rejects exact-match commands with arguments", () => {
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/settings foo")).toBe(false);
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/resume x")).toBe(false);
		});

		it("matches arg-taking commands with or without arguments", () => {
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/model")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/model gpt-4")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/login provider")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(noExtensions, "/compact 5")).toBe(true);
		});

		it("falls back to extension commands", () => {
			const withExtension = { isExtensionCommand: (text: string) => text.startsWith("/ext-") };
			expect(prototype.isKnownSlashCommand.call(withExtension, "/ext-foo")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(withExtension, "/ext-foo bar")).toBe(true);
			expect(prototype.isKnownSlashCommand.call(withExtension, "/unknownthing")).toBe(false);
		});
	});

	it("re-attaches images when a bash submit is rejected because bash is running", async () => {
		const context = createSubmitContext();
		context.session.isBashRunning = true;
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		const attachment = { bytes: new Uint8Array([1]), mimeType: "image/png", width: 1, height: 1 };
		await context.defaultEditor.onSubmit?.("!ls", [attachment]);

		expect(context.editor.setText).toHaveBeenCalledWith("!ls");
		expect(context.editor.addImage).toHaveBeenCalledWith(attachment);
		expect(context.showWarning).toHaveBeenCalledWith(
			"A bash command is already running. Press Esc to cancel it first.",
		);
		expect(context.pendingUserInputs).toEqual([]);
	});

	describe("getUserMessageText", () => {
		const imagePart = { type: "image", mimeType: "image/png", data: "ZmFrZQ==" };

		it("appends image labels after the text", () => {
			const message = {
				role: "user",
				content: [{ type: "text", text: "see below" }, imagePart, imagePart],
			};
			expect(interactiveModePrototype.getUserMessageText.call({}, message)).toBe("see below [Image #1] [Image #2]");
		});

		it("returns only labels for image-only messages", () => {
			const message = { role: "user", content: [imagePart] };
			expect(interactiveModePrototype.getUserMessageText.call({}, message)).toBe("[Image #1]");
		});

		it("returns plain text for string content", () => {
			const message = { role: "user", content: "hello" };
			expect(interactiveModePrototype.getUserMessageText.call({}, message)).toBe("hello");
		});
	});
});
