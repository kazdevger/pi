import type { ImageContent } from "@earendil-works/pi-ai";
import type { ImageAttachment } from "@earendil-works/pi-tui";

import { resizeImage } from "./image-resize.ts";
import { loadPhoton } from "./photon.ts";

export type { ImageAttachment } from "@earendil-works/pi-tui";

/**
 * Compress clipboard image bytes into an editor attachment.
 *
 * The payload is decoded (decompressed), resized to the provider inline
 * limits, and re-encoded (compressed) in the worker thread; only the small
 * encoded result ever reaches the main process. The returned attachment
 * therefore holds compressed bytes plus the decoded pixel dimensions, so the
 * TUI never keeps raw RGBA buffers in memory.
 *
 * Returns null when the image cannot be decoded or compressed.
 */
export async function compressImageAttachment(bytes: Uint8Array, mimeType: string): Promise<ImageAttachment | null> {
	const resized = await resizeImage(bytes, mimeType, {});
	if (!resized) {
		return null;
	}

	if (!resized.wasResized) {
		// Already within the size limits: keep the original payload untouched.
		return {
			bytes,
			mimeType: resized.mimeType,
			width: resized.width,
			height: resized.height,
		};
	}

	return {
		bytes: Buffer.from(resized.data, "base64"),
		mimeType: resized.mimeType,
		width: resized.width,
		height: resized.height,
	};
}

/**
 * Convert an attachment to an `ImageContent` block for the model API.
 * The base64 payload is materialized only here, at send time.
 */
export function imageAttachmentToContent(attachment: ImageAttachment): ImageContent {
	return {
		type: "image",
		data: Buffer.from(attachment.bytes).toString("base64"),
		mimeType: attachment.mimeType,
	};
}

/**
 * A fully decoded (decompressed) image: raw RGBA pixels.
 *
 * This is the memory-heavy form (~4 bytes/pixel, e.g. 16 MB for a 2000x2000
 * image). Decode it only when pixels are actually needed, drop the reference
 * as soon as the caller is done, and never retain it across turns.
 */
export interface DecodedImage {
	width: number;
	height: number;
	rgba: Uint8Array;
}

/**
 * Decode (decompress) an attachment's compressed payload into raw RGBA
 * pixels. Returns null when the payload cannot be decoded.
 *
 * The decoded pixel buffer is an independent copy; the WASM image is freed
 * before this returns.
 */
export async function decompressImageAttachment(attachment: ImageAttachment): Promise<DecodedImage | null> {
	const photon = await loadPhoton();
	if (!photon) {
		return null;
	}

	let image: ReturnType<typeof photon.PhotonImage.new_from_byteslice> | undefined;
	try {
		image = photon.PhotonImage.new_from_byteslice(attachment.bytes);
		return {
			width: image.get_width(),
			height: image.get_height(),
			rgba: image.get_raw_pixels(),
		};
	} catch {
		return null;
	} finally {
		image?.free();
	}
}
