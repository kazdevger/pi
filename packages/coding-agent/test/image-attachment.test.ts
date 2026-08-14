import { describe, expect, test } from "vitest";

import {
	compressImageAttachment,
	decompressImageAttachment,
	imageAttachmentToContent,
} from "../src/utils/image-attachment.ts";
import { loadPhoton } from "../src/utils/photon.ts";

/**
 * Generate a solid-color PNG of the given size using Photon itself.
 * Returns null when the WASM backend is unavailable (e.g. in some Bun
 * standalone layouts).
 */
async function makePng(width: number, height: number): Promise<Uint8Array | null> {
	const photon = await loadPhoton();
	if (!photon) {
		return null;
	}

	// RGBA buffer: gradient so JPEG/PNG encoding exercises real content.
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		rgba[i * 4] = (i * 7) % 256;
		rgba[i * 4 + 1] = (i * 13) % 256;
		rgba[i * 4 + 2] = (i * 31) % 256;
		rgba[i * 4 + 3] = 255;
	}

	const image = new photon.PhotonImage(rgba, width, height);
	try {
		return new Uint8Array(image.get_bytes());
	} finally {
		image.free();
	}
}

describe("compressImageAttachment", () => {
	test("resizes oversized images and returns compressed bytes", async () => {
		const png = await makePng(3000, 2000);
		if (!png) return; // photon unavailable: skip

		const attachment = await compressImageAttachment(png, "image/png");
		expect(attachment).not.toBeNull();
		expect(attachment!.width).toBeLessThanOrEqual(2000);
		expect(attachment!.height).toBeLessThanOrEqual(2000);
		// Decoded payload must be strictly smaller than the raw 3000x2000 input.
		expect(attachment!.bytes.byteLength).toBeLessThan(png.byteLength);
		// The result must be decodable again (round-trip through the real backend).
		const decoded = await decompressImageAttachment(attachment!);
		expect(decoded).not.toBeNull();
		expect(decoded!.width).toBe(attachment!.width);
		expect(decoded!.height).toBe(attachment!.height);
		expect(decoded!.rgba.byteLength).toBe(attachment!.width * attachment!.height * 4);
	});

	test("keeps already-small images untouched", async () => {
		const png = await makePng(32, 32);
		if (!png) return; // photon unavailable: skip

		const attachment = await compressImageAttachment(png, "image/png");
		expect(attachment).not.toBeNull();
		expect(attachment!.width).toBe(32);
		expect(attachment!.height).toBe(32);
		// Within limits: the original payload is reused, not re-encoded.
		expect(attachment!.bytes).toBe(png);
	});

	test("returns null for undecodable bytes", async () => {
		const garbage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		const attachment = await compressImageAttachment(garbage, "image/png");
		expect(attachment).toBeNull();
	});
});

describe("imageAttachmentToContent", () => {
	test("produces a base64 image block that round-trips", () => {
		const attachment = {
			bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
			mimeType: "image/png",
			width: 10,
			height: 10,
		};
		const content = imageAttachmentToContent(attachment);
		expect(content.type).toBe("image");
		expect(content.mimeType).toBe("image/png");
		expect(Buffer.from(content.data, "base64")).toEqual(Buffer.from(attachment.bytes));
	});
});

describe("decompressImageAttachment", () => {
	test("decodes a payload into raw RGBA pixels", async () => {
		const png = await makePng(16, 8);
		if (!png) return; // photon unavailable: skip

		const attachment = await compressImageAttachment(png, "image/png");
		expect(attachment).not.toBeNull();

		const decoded = await decompressImageAttachment(attachment!);
		expect(decoded).not.toBeNull();
		expect(decoded!.width).toBe(16);
		expect(decoded!.height).toBe(8);
		expect(decoded!.rgba.byteLength).toBe(16 * 8 * 4);
	});

	test("returns null for undecodable payloads", async () => {
		const decoded = await decompressImageAttachment({
			bytes: new Uint8Array([9, 9, 9]),
			mimeType: "image/png",
			width: 1,
			height: 1,
		});
		expect(decoded).toBeNull();
	});
});
