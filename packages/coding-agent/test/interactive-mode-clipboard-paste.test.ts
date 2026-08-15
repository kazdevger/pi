import { beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

const mocks = vi.hoisted(() => ({
	readClipboardImage: vi.fn(),
	readClipboardText: vi.fn(),
	compressImageAttachment: vi.fn(),
}));

vi.mock("../src/utils/clipboard-image.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/utils/clipboard-image.ts")>();
	return { ...actual, readClipboardImage: mocks.readClipboardImage };
});
vi.mock("../src/utils/clipboard.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/utils/clipboard.ts")>();
	return { ...actual, readClipboardText: mocks.readClipboardText };
});
vi.mock("../src/utils/image-attachment.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/utils/image-attachment.ts")>();
	return { ...actual, compressImageAttachment: mocks.compressImageAttachment };
});

type PasteContext = {
	editor: {
		addImage?: (attachment: unknown) => void;
		insertTextAtCursor?: (text: string) => void;
	};
	ui: { requestRender: () => void };
};

const pastePrototype = InteractiveMode.prototype as unknown as {
	handleClipboardPaste(this: PasteContext, options?: { imageOnly?: boolean }): Promise<void>;
};

function createPasteContext(): PasteContext {
	return {
		editor: { addImage: vi.fn(), insertTextAtCursor: vi.fn() },
		ui: { requestRender: vi.fn() },
	};
}

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

describe("InteractiveMode clipboard paste", () => {
	beforeEach(() => {
		mocks.readClipboardImage.mockReset();
		mocks.readClipboardText.mockReset();
		mocks.compressImageAttachment.mockReset();
	});

	it("skips the text fallback for image-only (release-triggered) pastes", async () => {
		mocks.readClipboardImage.mockResolvedValue(null);
		mocks.readClipboardText.mockResolvedValue("clipboard text");
		const context = createPasteContext();

		await pastePrototype.handleClipboardPaste.call(context, { imageOnly: true });

		expect(mocks.readClipboardText).not.toHaveBeenCalled();
		expect(context.editor.insertTextAtCursor).not.toHaveBeenCalled();
		expect(context.ui.requestRender).not.toHaveBeenCalled();
	});

	it("inserts clipboard text without imageOnly", async () => {
		mocks.readClipboardImage.mockResolvedValue(null);
		mocks.readClipboardText.mockResolvedValue("clipboard text");
		const context = createPasteContext();

		await pastePrototype.handleClipboardPaste.call(context);

		expect(mocks.readClipboardText).toHaveBeenCalledTimes(1);
		expect(context.editor.insertTextAtCursor).toHaveBeenCalledWith("clipboard text");
		expect(context.ui.requestRender).toHaveBeenCalledTimes(1);
	});

	it("attaches a clipboard image for both image-only and normal pastes", async () => {
		mocks.readClipboardImage.mockResolvedValue({ bytes: PNG_BYTES, mimeType: "image/png" });
		const attachment = { bytes: PNG_BYTES, mimeType: "image/png", width: 4, height: 5 };
		mocks.compressImageAttachment.mockResolvedValue(attachment);

		const imageOnlyContext = createPasteContext();
		await pastePrototype.handleClipboardPaste.call(imageOnlyContext, { imageOnly: true });
		expect(imageOnlyContext.editor.addImage).toHaveBeenCalledWith(attachment);
		expect(imageOnlyContext.editor.insertTextAtCursor).not.toHaveBeenCalled();

		const normalContext = createPasteContext();
		await pastePrototype.handleClipboardPaste.call(normalContext);
		expect(normalContext.editor.addImage).toHaveBeenCalledWith(attachment);
		expect(normalContext.editor.insertTextAtCursor).not.toHaveBeenCalled();
	});
});
