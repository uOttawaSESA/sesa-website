const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Map([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/gif", "gif"],
]);

export interface EventImage {
    bytes: Buffer;
    contentType: string;
    filename: string;
}

export async function downloadEventImage(
    imageUrl: string,
    allowedHosts: readonly string[],
): Promise<EventImage> {
    const url = new URL(imageUrl);
    if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !allowedHosts.includes(url.hostname.toLowerCase())
    ) {
        throw new Error("Event image URL is not from an allowed HTTPS host");
    }

    const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
        throw new Error(`Event image download failed with HTTP ${response.status}`);
    }

    const contentType = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
    const extension = contentType ? IMAGE_TYPES.get(contentType) : undefined;
    if (!contentType || !extension) {
        throw new Error(`Unsupported event image content type: ${contentType ?? "missing"}`);
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
        throw new Error(`Event image exceeds the ${MAX_IMAGE_BYTES}-byte limit`);
    }

    if (!response.body) {
        throw new Error("Event image response did not contain a body");
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_IMAGE_BYTES) {
            await reader.cancel();
            throw new Error(`Event image exceeds the ${MAX_IMAGE_BYTES}-byte limit`);
        }
        chunks.push(value);
    }

    return {
        bytes: Buffer.concat(chunks.map(chunk => Buffer.from(chunk))),
        contentType,
        filename: `event-image.${extension}`,
    };
}

export function toDiscordImageDataUri(image: EventImage): string {
    return `data:${image.contentType};base64,${image.bytes.toString("base64")}`;
}
