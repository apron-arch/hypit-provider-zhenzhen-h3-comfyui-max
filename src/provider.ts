import { canonicalize, defineEndpoint, wakeAfter } from "@hypit/hypit/endpoint";
import type { AsyncEndpoint, CredentialRef, EndpointRequest } from "@hypit/hypit/endpoint";
import {
  compileWireRequest, generationTypes, mappingSupportsRequest,
  sealGeneratedVideoSet, selectWireModelForRequest,
} from "@hypit/generation";
import type { GenerationRequest, GenerationWireMapping } from "@hypit/generation";
import {
  DEFAULT_BASE_URL, DEFAULT_MODEL, MAX_AUDIO, MAX_AUDIO_TOTAL_BYTES, MAX_IMAGES, MAX_IMAGE_TOTAL_BYTES,
  MAX_SECONDS, MIN_SECONDS, RATIOS, RESOLUTIONS, USER_AGENT,
  address, object, parseTask, publicFailure, publicMediaAddress, referenceExtension, secretOf, taskId, toSeedancePayload, validateReferenceMedia,
} from "./translate.js";

export { DEFAULT_MODEL, parseTask, toSeedancePayload } from "./translate.js";

export const providerModule = { name: "hypit-provider-zhenzhen-h3-comfyui-max", version: "1" } as const;

// Hypit's Seedance author module exposes four fixed invocation slots. This Provider
// publishes the requested service model through the `seedance-2-mini` slot so SVML
// can route to it without a new author surface.
export const capability = { module: { name: "@hypit/seedance", version: "1" }, name: "seedance-2-mini" } as const;

export const mapping: GenerationWireMapping = {
  capability, result: "video", routes: [{ model: "seedance-2-mini" }],
  fields: {
    prompt: { as: "value", field: "prompt" },
    duration: { as: "value", field: "duration" },
    resolution: { as: "value", field: "resolution" },
    aspectRatio: { as: "value", field: "ratio" },
    generateAudio: { as: "value", field: "audio" },
    webSearch: { as: "value", field: "search" },
    referenceImage: { as: "itemObject", field: "references", urlKey: "url", fieldKeys: { personReference: "person" } },
    referenceVideo: { as: "itemObject", field: "videoReferences", urlKey: "url", fieldKeys: { personReference: "person" } },
    referenceAudio: { as: "urlArray", field: "audioReferences" },
    firstFrame: { as: "url", field: "firstFrame", resourceFields: ["personReference"] },
    lastFrame: { as: "url", field: "lastFrame", resourceFields: ["personReference"] },
  },
};

export function serviceSupport(request: EndpointRequest) {
  const constraints = request.constraints as unknown as GenerationRequest;
  const ports = constraints.ports;
  const duration = ports.duration?.[0];
  if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration) || duration < MIN_SECONDS || duration > MAX_SECONDS)) {
    return { status: "unsupported" as const,
      reason: `H3 ComfyUI Max renders whole-second durations from ${MIN_SECONDS} to ${MAX_SECONDS}` };
  }
  const resolution = ports.resolution?.[0];
  if (resolution !== undefined && RESOLUTIONS[String(resolution)] === undefined) {
    return { status: "unsupported" as const,
      reason: `H3 ComfyUI Max does not render ${String(resolution)}` };
  }
  const ratio = ports.aspectRatio?.[0];
  if (ratio !== undefined && !RATIOS.has(String(ratio))) {
    return { status: "unsupported" as const,
      reason: `H3 ComfyUI Max renders 16:9 or 9:16, not ${String(ratio)}` };
  }
  if ((ports.referenceVideo?.length ?? 0) > 0) {
    return { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept reference video" };
  }
  if ((ports.lastFrame?.length ?? 0) > 0) {
    return { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept a last frame" };
  }
  if ((ports.firstFrame?.length ?? 0) > 0) {
    return { status: "unsupported" as const,
      reason: "H3 ComfyUI Max has no first-frame constraint; use referenceImage instead" };
  }
  if ((ports.referenceImage?.length ?? 0) > MAX_IMAGES) {
    return { status: "unsupported" as const, reason: `H3 ComfyUI Max accepts at most ${MAX_IMAGES} reference images` };
  }
  if ((ports.referenceAudio?.length ?? 0) > MAX_AUDIO) {
    return { status: "unsupported" as const, reason: `H3 ComfyUI Max accepts at most ${MAX_AUDIO} reference audio clips` };
  }
  if (ports.webSearch?.[0] === true) {
    return { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept web search" };
  }
  if (ports.generateAudio?.[0] === true) {
    return { status: "unsupported" as const, reason: "H3 ComfyUI Max has no generate-audio switch" };
  }
  const pending = request.pendingInputs?.map((slot) => slot.input) ?? [];
  for (const input of pending) {
    if (input === "referenceVideo") return { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept reference video" };
    if (input === "lastFrame") return { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept a last frame" };
    if (input === "firstFrame") return { status: "unsupported" as const, reason: "H3 ComfyUI Max has no first-frame constraint; use referenceImage instead" };
  }
  try {
    selectWireModelForRequest(mapping, constraints, pending);
  } catch (error) {
    return { status: "unsupported" as const, reason: error instanceof Error ? error.message : String(error) };
  }
  return mappingSupportsRequest(mapping, request.constraints)
    ? { status: "supported" as const }
    : { status: "unsupported" as const, reason: "H3 ComfyUI Max does not accept one of the requested inputs" };
}

export function createSeedanceH3Provider(options: {
  instance: string; pool: string; apiKey: CredentialRef;
  baseUrl?: string; model?: string; concurrency?: number; pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
}) {
  const base = address(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/u, "");
  const model = options.model ?? DEFAULT_MODEL;
  if (model !== DEFAULT_MODEL) throw new Error(`This Provider only supports ${DEFAULT_MODEL}`);
  if (!Number.isSafeInteger(options.concurrency ?? 1) || (options.concurrency ?? 1) < 1) {
    throw new Error("Seedance concurrency must be a positive safe integer");
  }
  if (!Number.isSafeInteger(options.pollIntervalMs ?? 5_000) || (options.pollIntervalMs ?? 5_000) < 1) {
    throw new Error("Seedance pollIntervalMs must be a positive safe integer");
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  const interval = options.pollIntervalMs ?? 5_000;

  async function json(path: string, secret: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const response = await fetcher(`${base}${path}`, {
      ...init,
      headers: {
        "user-agent": USER_AGENT,
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...init.headers,
      },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      let error: ReturnType<typeof publicFailure>;
      try {
        const body = object(await response.json());
        error = publicFailure(body.error ?? body);
      } catch { /* Keep HTTP evidence when the service has no public error body. */ }
      const requestId = response.headers.get("x-request-id");
      throw Object.assign(new Error(`Seedance ${init.method ?? "GET"} ${path} returned HTTP ${response.status}`
        + (requestId === null ? "" : `; request=${requestId}`)
        + (error === undefined ? "" : `; ${error.code}: ${error.message}`)),
      { status: response.status }, error === undefined ? {} : { code: error.code });
    }
    return object(await response.json());
  }

  async function upload(secret: string, bytes: Uint8Array, mediaType: string): Promise<string> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(bytes)], { type: mediaType }), `reference.${referenceExtension(mediaType)}`);
    const response = await fetcher(`${base}/v1/files/upload`, {
      method: "POST",
      headers: { "user-agent": USER_AGENT, authorization: `Bearer ${secret}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.text()).slice(0, 500).replace(/https?:\/\/\S+/giu, "[redacted-url]"); } catch { /* Keep HTTP status. */ }
      throw new Error(`Seedance POST /v1/files/upload returned HTTP ${response.status}${detail === "" ? "" : `; ${detail}`}`);
    }
    const result = object(await response.json());
    const url = result.url;
    if (typeof url !== "string" || url.length === 0) throw new Error("Seedance upload returned no URL");
    return publicMediaAddress(url);
  }

  const endpoint: AsyncEndpoint = {
    async start(context) {
      const supported = serviceSupport(context.need);
      if (supported.status === "unsupported") throw new Error(supported.reason);
      const secret = secretOf(context.credentials);
      const authored = context.need.constraints as unknown as GenerationRequest;
      let imageBytes = 0;
      let audioBytes = 0;
      await context.reportProgress?.({ phase: `Uploading references for ${model}` });
      const compiled = await compileWireRequest(mapping, authored,
        async (artifact, _fields) => {
          const bytes = await context.resources.get(artifact.resource);
          if (bytes === undefined) throw new Error("Reference media is unavailable");
          const validated = validateReferenceMedia(bytes);
          if (validated.mediaType.startsWith("image/")) {
            imageBytes += validated.size;
            if (imageBytes > MAX_IMAGE_TOTAL_BYTES) {
              throw new Error(`H3 ComfyUI Max reference images must total at most ${MAX_IMAGE_TOTAL_BYTES} bytes`);
            }
          } else {
            audioBytes += validated.size;
            if (audioBytes > MAX_AUDIO_TOTAL_BYTES) {
              throw new Error(`H3 ComfyUI Max reference audio must total at most ${MAX_AUDIO_TOTAL_BYTES} bytes`);
            }
          }
          return upload(secret, bytes, validated.mediaType);
        });
      const payload = toSeedancePayload(object(compiled.input), model);
      await context.reportProgress?.({ phase: `Submitting Seedance ${model} task` });
      let created: Record<string, unknown>;
      try {
        created = await json("/v1/video/generations", secret, {
          method: "POST", body: JSON.stringify(payload),
        });
      } catch (error) {
        const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
        if (status === undefined || status >= 500) {
          throw new Error("Seedance submission outcome is unknown; the task may already exist. Check Seedance before retrying.", { cause: error });
        }
        throw error;
      }
      const id = taskId(created), handle = { id }, receipt = { id };
      await context.checkpoint?.({ handle, receipt });
      return { ...wakeAfter(handle, interval), receipt };
    },

    async poll(context) {
      const secret = secretOf(context.credentials);
      const id = Object(context.handle).id;
      if (typeof id !== "string" || id.length === 0) throw new Error("Seedance task handle is invalid");
      let response: Record<string, unknown>;
      try {
        response = await json(`/v1/video/generations/${encodeURIComponent(id)}`, secret);
      } catch (error) {
        const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
        if (status === 429 || (status !== undefined && status >= 500)) {
          return wakeAfter({ id }, interval, Date.now(), { phase: "poll-retry" });
        }
        throw error;
      }
      const state = parseTask(response);
      if (state.status === "pending") {
        return wakeAfter({ id }, interval, Date.now(), { phase: state.phase });
      }
      if (state.status === "failed") {
        return { status: "failed", receipt: { id }, failure: {
          code: state.code, message: `Seedance task ${id} failed: ${state.message}`,
        } };
      }
      return { status: "ready", handle: { id, url: state.url } };
    },

    async collect(context) {
      const handle = context.handle as { url?: unknown };
      if (typeof handle.url !== "string" || handle.url.length === 0) throw new Error("Seedance result URL is missing");
      const url = address(handle.url);
      await context.reportProgress?.({ phase: "Receiving Seedance video" });
      const response = await fetcher(url, {
        headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(600_000),
      });
      if (!response.ok) throw new Error(`Seedance video download returned HTTP ${response.status}`);
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim();
      if (!mediaType?.startsWith("video/")) throw new Error("Seedance returned a non-video result");
      const artifact = await context.resources.put(new Uint8Array(await response.arrayBuffer()), mediaType);
      return { status: "completed", result: { value: {
        kind: "inline", value: canonicalize(sealGeneratedVideoSet({ videos: [artifact] })),
      } } };
    },
  };

  return defineEndpoint({
    instance: options.instance, pool: options.pool,
    credentials: { apiKey: options.apiKey },
    credentialInputs: { apiKey: { label: "Seedance API key (sk-...)" } },
    defaultConcurrency: options.concurrency ?? 1,
    actionLimits: { submit: { concurrency: 1 }, poll: { concurrency: 4 }, collect: { concurrency: 2 } },
    pricing: { kind: "page", url: "https://api.seedance.nz/docs/" },
    async readPricing() {
      return [{ source: "https://api.seedance.nz/docs/", data: canonicalize({
        model, currency: "USD", perSecond: 0.003, minSeconds: MIN_SECONDS, maxSeconds: MAX_SECONDS,
      }), summary: "H3 ComfyUI Max is billed by Seedance at $0.003 per output second; reference uploads are free." }];
    },
    capabilities: [{
      capability, returns: generationTypes.videoSet, lifecycle: "asynchronous",
      supports: serviceSupport, endpoint,
    }],
  });
}
