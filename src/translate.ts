export const DEFAULT_MODEL = "minimax-h3-comfyui-max";
export const DEFAULT_BASE_URL = "https://api.seedance.nz";
export const USER_AGENT = "hypit-provider-zhenzhen-h3-comfyui-max/0.2.2";

// Hypit authors in 480p/720p; H3 ComfyUI Max accepts 480p/608p/768p/896p/1088p/1280p/1440p.
export const RESOLUTIONS: Readonly<Record<string, string>> = Object.freeze({
  "480p": "480p", "608p": "608p", "720p": "768p", "768p": "768p",
  "896p": "896p", "1088p": "1088p", "1280p": "1280p", "1440p": "1440p",
});
export const RATIOS = new Set(["16:9", "9:16"]);
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 15;
export const MAX_IMAGES = 9;
export const MAX_AUDIO = 3;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_TOTAL_BYTES = 80 * 1024 * 1024;
export const MAX_AUDIO_TOTAL_BYTES = 10 * 1024 * 1024;

export function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function object(value: unknown): Record<string, unknown> {
  const result = asObject(value);
  if (result === undefined) throw new Error("Expected Seedance response object");
  return result;
}

export function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Expected nonempty Seedance text");
  return value;
}

export function address(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Seedance media URLs require HTTPS or loopback HTTP");
  }
  return url.href;
}

export function publicFailure(value: unknown): { code: string; message: string } | undefined {
  const error = asObject(value);
  if (error === undefined) return undefined;
  const code = error.code;
  const message = error.message;
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return { code, message: message.replace(/https?:\/\/\S+/giu, "[redacted-url]") };
}

export function publicMediaAddress(value: unknown): string {
  const raw = text(value);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("H3 ComfyUI Max reference media must be a valid public HTTPS URL"); }
  if (url.protocol !== "https:") {
    throw new Error("H3 ComfyUI Max reference media must use a public HTTPS URL");
  }
  return url.href;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** Validate by file signature; the upload part still needs a matching filename extension. */
export function referenceMediaType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | "audio/mpeg" | "audio/wav" {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  if (startsWith(bytes, [0x49, 0x44, 0x33]) || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return "audio/mpeg";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)) return "audio/wav";
  throw new Error("H3 ComfyUI Max references must be PNG, JPEG, WebP, MP3 or WAV");
}

export function referenceExtension(mediaType: string): string {
  switch (mediaType) {
    case "image/png": return "png";
    case "image/jpeg": return "jpg";
    case "image/webp": return "webp";
    case "audio/mpeg": return "mp3";
    case "audio/wav": return "wav";
    default: throw new Error(`H3 ComfyUI Max has no upload extension for ${mediaType}`);
  }
}

export function validateReferenceMedia(bytes: Uint8Array): { mediaType: ReturnType<typeof referenceMediaType>; size: number } {
  const mediaType = referenceMediaType(bytes);
  const size = bytes.byteLength;
  if (mediaType.startsWith("image/")) {
    if (size > MAX_IMAGE_BYTES) throw new Error(`H3 ComfyUI Max images must be at most ${MAX_IMAGE_BYTES} bytes each`);
  } else if (size > MAX_AUDIO_TOTAL_BYTES) {
    throw new Error(`H3 ComfyUI Max reference audio must total at most ${MAX_AUDIO_TOTAL_BYTES} bytes`);
  }
  return { mediaType, size };
}

export function secretOf(credentials: Readonly<Record<string, { secret: string } | undefined>>): string {
  return text(credentials.apiKey?.secret);
}

/** Translate Hypit's compiled wire request into the documented H3 ComfyUI Max payload. */
export function toSeedancePayload(wire: Record<string, unknown>, model: string): Record<string, unknown> {
  if (model !== DEFAULT_MODEL) throw new Error(`This Provider only supports ${DEFAULT_MODEL}`);
  if (typeof wire.prompt !== "string" || wire.prompt.trim().length === 0) throw new Error("Expected nonempty Seedance text");
  if (wire.firstFrame !== undefined) throw new Error("H3 ComfyUI Max has no first-frame constraint; use referenceImage instead");
  if (wire.lastFrame !== undefined) throw new Error("H3 ComfyUI Max does not accept a last frame");
  if (Array.isArray(wire.videoReferences) && wire.videoReferences.length > 0) {
    throw new Error("H3 ComfyUI Max does not accept reference video");
  }
  if (wire.search === true) throw new Error("H3 ComfyUI Max does not accept web search");
  if (wire.audio === true) throw new Error("H3 ComfyUI Max has no generate-audio switch");

  const prompt = wire.prompt;
  const authoredSeconds = wire.duration === undefined ? 5 : Number(wire.duration);
  if (!Number.isInteger(authoredSeconds) || authoredSeconds < MIN_SECONDS || authoredSeconds > MAX_SECONDS) {
    throw new Error(`H3 ComfyUI Max requires a whole-second duration from ${MIN_SECONDS} to ${MAX_SECONDS}`);
  }
  const authoredResolution = wire.resolution === undefined ? "480p" : String(wire.resolution);
  const resolution = RESOLUTIONS[authoredResolution];
  if (resolution === undefined) throw new Error(`H3 ComfyUI Max does not render ${authoredResolution}`);
  const authoredRatio = wire.ratio === undefined ? "16:9" : String(wire.ratio);
  if (!RATIOS.has(authoredRatio)) throw new Error(`H3 ComfyUI Max does not render ${authoredRatio}`);

  const metadata: Record<string, unknown> = { resolution, ratio: authoredRatio };
  const images: string[] = [];
  const references = Array.isArray(wire.references) ? wire.references : [];
  for (const reference of references) {
    const url = typeof reference === "string" ? reference : asObject(reference)?.url;
    if (url !== undefined) images.push(publicMediaAddress(url));
  }
  if (images.length > MAX_IMAGES) throw new Error(`H3 ComfyUI Max accepts at most ${MAX_IMAGES} reference images`);

  const audioReferences = Array.isArray(wire.audioReferences) ? wire.audioReferences : [];
  const audioUrls = audioReferences.map((value) => publicMediaAddress(value));
  if (audioUrls.length > MAX_AUDIO) throw new Error(`H3 ComfyUI Max accepts at most ${MAX_AUDIO} reference audio clips`);
  if (audioUrls.length > 0) metadata.audio_urls = audioUrls;

  const payload: Record<string, unknown> = { model, prompt, seconds: String(authoredSeconds), metadata };
  if (images.length > 0) payload.images = images;
  return payload;
}

export type SeedanceTaskState =
  | { readonly status: "pending"; readonly phase: string }
  | { readonly status: "failed"; readonly code: string; readonly message: string }
  | { readonly status: "ready"; readonly url: string };

/** Parse both the legacy TaskDto and the OpenAI-style video task response. */
export function parseTask(payload: Record<string, unknown>): SeedanceTaskState {
  const data = asObject(payload.data) ?? payload;
  const nested = asObject(data.data);
  const content = nested === undefined ? undefined : asObject(nested.content);
  const meta = asObject(payload.metadata);
  const status = text(data.status ?? payload.status).toUpperCase();

  if (["PENDING", "QUEUED", "RUNNING", "IN_PROGRESS", "PROCESSING"].includes(status)) {
    return { status: "pending", phase: status.toLowerCase() };
  }
  if (["FAILED", "FAILURE", "CANCELLED", "CANCELED"].includes(status)) {
    const error = publicFailure(data.error ?? payload.error);
    return { status: "failed", code: error?.code ?? "SEEDANCE_TASK_FAILED",
      message: error?.message ?? `Seedance task ended in ${status.toLowerCase()}` };
  }
  if (["SUCCESS", "SUCCEEDED", "COMPLETED"].includes(status)) {
    const url = data.result_url ?? meta?.url ?? content?.video_url ?? content?.url;
    if (url === undefined) throw new Error("Seedance task succeeded without a video URL");
    return { status: "ready", url: address(text(url)) };
  }
  throw new Error(`Seedance returned an unknown task state: ${status}`);
}

export function taskId(payload: Record<string, unknown>): string {
  const data = asObject(payload.data) ?? {};
  const candidates = [payload.id, payload.task_id, data.id, data.task_id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  throw new Error("Seedance submission returned no task id");
}
