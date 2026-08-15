import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor, type ImageAttachment } from "../src/components/editor.ts";
import type { TUI } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

/** Create a TUI with a virtual terminal for testing */
function createTestTUI(cols = 80, rows = 24): TUI {
	return new TuiMainScreen(new VirtualTerminal(cols, rows));
}

function makeAttachment(id: number): ImageAttachment {
	return {
		bytes: new Uint8Array([1, 2, 3, id]),
		mimeType: "image/png",
		width: 10 + id,
		height: 5 + id,
	};
}

describe("Editor image attachments", () => {
	it("inserts an [Image #1] marker at the cursor position", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("hello ");
		editor.addImage(makeAttachment(1));
		assert.strictEqual(editor.getText(), "hello [Image #1]");
		assert.strictEqual(editor.getImages().length, 1);
	});

	it("numbers each pasted image sequentially", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(2));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(3));
		assert.strictEqual(editor.getText(), "[Image #1] [Image #2] [Image #3]");
		assert.deepStrictEqual(
			editor.getImages().map((a) => a.width),
			[11, 12, 13],
		);
	});

	it("rejects empty payloads", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage({ bytes: new Uint8Array(0), mimeType: "image/png", width: 1, height: 1 });
		assert.strictEqual(editor.getText(), "");
		assert.strictEqual(editor.getImages().length, 0);
	});

	it("submits text with markers stripped and attachments in marker order", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let submittedText: string | undefined;
		let submittedImages: ImageAttachment[] | undefined;
		editor.onSubmit = (text, images) => {
			submittedText = text;
			submittedImages = images;
		};

		const first = makeAttachment(1);
		const second = makeAttachment(2);
		editor.addImage(first);
		editor.handleInput(" see attached");

		// Insert the second image before the first in the text (appearance order).
		editor.handleInput("\x01"); // Ctrl+A (cursor to start)
		editor.addImage(second);

		assert.strictEqual(editor.getText(), "[Image #2][Image #1] see attached");
		editor.handleInput("\r"); // Enter (submit)

		assert.strictEqual(submittedText, "see attached");
		assert.strictEqual(submittedImages?.length, 2);
		assert.strictEqual(submittedImages?.[0], second);
		assert.strictEqual(submittedImages?.[1], first);
		// Registry is cleared after submit.
		assert.strictEqual(editor.getImages().length, 0);
		assert.strictEqual(editor.getText(), "");
	});

	it("submits without images when no markers are present", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let submittedImages: ImageAttachment[] | undefined = [makeAttachment(9)];
		editor.onSubmit = (_text, images) => {
			submittedImages = images;
		};
		editor.handleInput("plain text");
		editor.handleInput("\r");
		assert.strictEqual(submittedImages, undefined);
	});

	it("leaves manually typed [Image #N] text untouched", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let submittedText = "";
		let submittedImages: ImageAttachment[] | undefined = [];
		editor.onSubmit = (text, images) => {
			submittedText = text;
			submittedImages = images;
		};
		editor.handleInput("see [Image #7] please");
		editor.handleInput("\r");
		assert.strictEqual(submittedText, "see [Image #7] please");
		assert.strictEqual(submittedImages, undefined);
	});

	it("treats an image marker as a single unit for the left arrow", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("A");
		editor.addImage(makeAttachment(1));
		editor.handleInput("B");
		// Text: "A[Image #1]B", cursor at end.

		// Left arrow: past "B".
		editor.handleInput("\x1b[D");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 11 });

		// Left arrow: skip the entire marker.
		editor.handleInput("\x1b[D");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });
	});

	it("removes the attachment and renumbers markers on backspace", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(2));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(3));
		assert.strictEqual(editor.getText(), "[Image #1] [Image #2] [Image #3]");

		// Delete the last marker: registry shrinks, remaining ids stay put.
		editor.handleInput("\x7f");
		assert.strictEqual(editor.getText(), "[Image #1] [Image #2] ");
		assert.deepStrictEqual(
			editor.getImages().map((a) => a.width),
			[11, 12],
		);

		// Delete the first marker: the second is renumbered to #1.
		editor.handleInput("\x01"); // Ctrl+A (cursor to start)
		editor.handleInput("\x1b[C"); // land on the start of marker #1
		editor.handleInput("\x7f"); // delete marker #1
		assert.strictEqual(editor.getText(), " [Image #1] ");
		assert.deepStrictEqual(
			editor.getImages().map((a) => a.width),
			[12],
		);

		// Delete the remaining marker (a trailing space precedes it at the cursor).
		editor.handleInput("\x05"); // Ctrl+E (cursor to end)
		editor.handleInput("\x7f"); // removes the trailing space
		editor.handleInput("\x7f"); // removes the marker
		assert.strictEqual(editor.getText(), " ");
		assert.strictEqual(editor.getImages().length, 0);
	});

	it("clears the attachment registry on setText", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.setText("replaced");
		assert.strictEqual(editor.getText(), "replaced");
		assert.strictEqual(editor.getImages().length, 0);
	});

	it("undoes an image attachment as a single unit", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput("x");
		assert.strictEqual(editor.getText(), "[Image #1]x");

		editor.handleInput("\x1b[45;5u"); // Ctrl+- (undo): removes the typed char
		assert.strictEqual(editor.getText(), "[Image #1]");
		assert.strictEqual(editor.getImages().length, 1);

		editor.handleInput("\x1b[45;5u"); // Ctrl+- (undo): removes the attachment
		assert.strictEqual(editor.getText(), "");
		assert.strictEqual(editor.getImages().length, 0);
	});

	it("submits an image-only draft with empty text", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		let submittedText: string | undefined;
		let submittedImages: ImageAttachment[] | undefined;
		editor.onSubmit = (text, images) => {
			submittedText = text;
			submittedImages = images;
		};

		editor.addImage(makeAttachment(1));
		editor.handleInput("\r"); // Enter (submit)

		assert.strictEqual(submittedText, "");
		assert.strictEqual(submittedImages?.length, 1);
	});

	it("does not renumber manually typed [Image #N] text on backspace", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("see [Image #5] please ");
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(2));
		assert.strictEqual(editor.getText(), "see [Image #5] please [Image #1] [Image #2]");

		// Delete marker #1: the manual `[Image #5]` text must stay untouched.
		editor.handleInput("\x05"); // Ctrl+E (cursor to end)
		editor.handleInput("\x7f"); // removes marker #2
		editor.handleInput("\x7f"); // removes the trailing space
		editor.handleInput("\x7f"); // removes marker #1
		assert.strictEqual(editor.getText(), "see [Image #5] please ");
		assert.strictEqual(editor.getImages().length, 0);
	});

	it("stripImageMarkers removes registry-backed markers only", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		const stripped = editor.stripImageMarkers("[Image #1] [Image #9]");
		assert.strictEqual(stripped, " [Image #9]");
	});

	it("cleans orphaned registry entries after forward delete", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		editor.addImage(makeAttachment(2));
		assert.strictEqual(editor.getImages().length, 2);

		// Place cursor before the second marker and delete it with the Delete key.
		editor.handleInput("\x01"); // Ctrl+A
		editor.handleInput("\x1b[C"); // skip marker #1
		editor.handleInput("\x1b[C"); // skip the space
		editor.handleInput("\x1b[3~"); // Delete key: removes marker #2 text
		assert.strictEqual(editor.getText(), "[Image #1] ");
		// The orphaned registry entry is dropped by getImages().
		assert.strictEqual(editor.getImages().length, 1);
	});

	it("treats an image marker as a single unit for word movement", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("X ");
		editor.addImage(makeAttachment(1));
		editor.handleInput(" Y");
		// Text: "X [Image #1] Y"

		editor.handleInput("\x01"); // Ctrl+A

		// Ctrl+Right: skip "X"
		editor.handleInput("\x1b[1;5C");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 1 });

		// Ctrl+Right: skip whitespace + marker in one unit
		editor.handleInput("\x1b[1;5C");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 12 });
	});

	it("character jump never lands inside an image marker", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("a");
		editor.addImage(makeAttachment(1));
		editor.handleInput("b");
		// Text: "a[Image #1]b", cursor at end.

		editor.handleInput("\x01"); // Ctrl+A
		editor.handleInput("\x1d"); // Ctrl+] (jump forward)
		editor.handleInput("g"); // 'g' first appears inside the marker

		const col = editor.getCursor().col;
		// Must be at a marker boundary, never inside the marker text.
		assert.ok(col === 1 || col === 11, `cursor landed inside marker at col ${col}`);
	});

	/** Simulate a large text paste that creates a `[paste #N ...]` marker. */
	function pasteWithMarker(editor: Editor): void {
		const bigContent = "line\n".repeat(20).trimEnd();
		editor.handleInput(`\x1b[200~${bigContent}\x1b[201~`);
	}

	it("keeps an image marker atomic when it precedes a paste marker", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" ");
		pasteWithMarker(editor);
		// Text: "[Image #1] [paste #1 +20 lines]"
		const text = editor.getText();
		assert.match(text, /^\[Image #1\] \[paste #1 \+20 lines\]$/);
		const imageMarkerLen = "[Image #1]".length;

		// Right-arrow from the start skips the whole image marker in one step.
		editor.handleInput("\x01"); // Ctrl+A
		editor.handleInput("\x1b[C");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: imageMarkerLen });

		// Left-arrow back over the image marker skips it in one step.
		editor.handleInput("\x1b[D");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: 0 });

		// Backspace just past the image marker removes it wholly.
		editor.handleInput("\x1b[C"); // onto the marker end (col imageMarkerLen)
		editor.handleInput("\x7f");
		assert.strictEqual(editor.getText(), " [paste #1 +20 lines]");
	});

	it("keeps an image marker atomic when it follows a paste marker", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("A ");
		pasteWithMarker(editor);
		editor.handleInput(" ");
		editor.addImage(makeAttachment(1));
		// Text: "A [paste #1 +20 lines] [Image #1]"
		const text = editor.getText();
		assert.match(text, /^A \[paste #1 \+20 lines\] \[Image #1\]$/);

		// Cursor is at the end; a left-arrow skips the image marker wholly.
		editor.handleInput("\x1b[D");
		const imageStart = text.indexOf("[Image #1]");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: imageStart });

		// Left past the space, then the paste marker is skipped wholly.
		editor.handleInput("\x1b[D"); // the space before the image marker
		editor.handleInput("\x1b[D"); // the paste marker as one unit
		const pasteStart = text.indexOf("[paste #");
		assert.deepStrictEqual(editor.getCursor(), { line: 0, col: pasteStart });
	});
});

describe("Editor image marker rendering", () => {
	const ORANGE = "\x1b[38;5;208m";
	const RESET_FG = "\x1b[39m";

	it("renders registered image markers in orange", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("see ");
		editor.addImage(makeAttachment(1));

		const rendered = editor.render(80).join("\n");
		assert.ok(rendered.includes(`${ORANGE}[Image #1]${RESET_FG}`), `got: ${rendered}`);
	});

	it("does not color manually typed markers without a registry entry", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.addImage(makeAttachment(1));
		editor.handleInput(" see [Image #9] please");

		const rendered = editor.render(80).join("\n");
		assert.ok(rendered.includes(`${ORANGE}[Image #1]${RESET_FG}`), `got: ${rendered}`);
		assert.ok(!rendered.includes(`${ORANGE}[Image #9]`), `got: ${rendered}`);
	});

	it("keeps stored text uncolored", () => {
		const editor = new Editor(createTestTUI(), defaultEditorTheme);
		editor.handleInput("see ");
		editor.addImage(makeAttachment(1));

		assert.strictEqual(editor.getText(), "see [Image #1]");
		assert.ok(!editor.getText().includes("\x1b["));
	});
});
