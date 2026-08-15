import { setKeybindings, TuiMainScreen } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { type KeybindingsConfig, KeybindingsManager } from "../src/core/keybindings.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";

afterEach(() => {
	setKeybindings(new KeybindingsManager());
});

function createEditor(bindings: KeybindingsConfig): {
	editor: CustomEditor;
	callbacks: Array<boolean | undefined>;
} {
	const keybindings = new KeybindingsManager(bindings);
	setKeybindings(keybindings);
	const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
	const callbacks: Array<boolean | undefined> = [];
	editor.onPasteImage = (imageOnly?: boolean) => {
		callbacks.push(imageOnly);
	};
	return { editor, callbacks };
}

const PASTE_BINDINGS: KeybindingsConfig = { "app.clipboard.pasteImage": ["ctrl+v", "alt+v"] };

describe("CustomEditor clipboard paste key release handling", () => {
	it("triggers an image-only probe on a release without a preceding press", () => {
		// Windows Terminal 1.25+ swallows Ctrl+V presses but forwards the release.
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.handleInput("\x1b[118;5:3u"); // Ctrl+V release
		expect(callbacks).toEqual([true]);
	});

	it("attaches on press and dedupes the matching release", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.handleInput("\x1b[118;5u"); // Ctrl+V press
		expect(callbacks).toEqual([undefined]);
		editor.handleInput("\x1b[118;5:3u"); // matching release
		expect(callbacks).toEqual([undefined]);
	});

	it("probes on release when the last press was a different key", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.handleInput("\x1bv"); // Alt+V press
		expect(callbacks).toEqual([undefined]);
		editor.handleInput("\x1b[118;5:3u"); // Ctrl+V release (no press seen for Ctrl+V)
		expect(callbacks).toEqual([undefined, true]);
	});

	it("ignores releases for other keys", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		let escapes = 0;
		editor.onAction("app.interrupt", () => {
			escapes++;
		});
		editor.handleInput("\x1b[27;1:3u"); // Escape release
		expect(escapes).toBe(0);
		expect(callbacks).toEqual([]);

		editor.handleInput("\x1b"); // Escape press still works
		expect(escapes).toBe(1);
		expect(callbacks).toEqual([]);
	});

	it("still pastes on press with the legacy Alt+V encoding", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.handleInput("\x1bv"); // Alt+V (legacy ESC+v)
		expect(callbacks).toEqual([undefined]);
	});

	it("does not probe when an extension handles the paste release", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.onExtensionShortcut = (data) => {
			expect(data).toBe("\x1b[118;5:3u");
			return true;
		};

		editor.handleInput("\x1b[118;5:3u"); // Ctrl+V release

		expect(callbacks).toEqual([]);
	});

	it("probes when an extension does not handle the paste release", () => {
		const { editor, callbacks } = createEditor(PASTE_BINDINGS);
		editor.onExtensionShortcut = () => false;

		editor.handleInput("\x1b[118;5:3u"); // Ctrl+V release

		expect(callbacks).toEqual([true]);
	});
});
