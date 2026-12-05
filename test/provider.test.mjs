import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installDistributionPackageResolution } from "../node_modules/@hypit/hypit/packages/loader/src/node/distribution-resolution.ts";

const hypitRoot = fileURLToPath(new URL("../node_modules/@hypit/hypit/", import.meta.url));
installDistributionPackageResolution([hypitRoot]);
const { createSeedanceH3Provider, serviceSupport } = await import("../dist/provider.js");

const model = "minimax-h3-comfyui-max";
const apiKey = { store: "test", key: "seedance.apiKey" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

function basePorts() {
  return {
    prompt: ["A teapot on a wooden table"],
    duration: [5],
    resolution: ["480p"],
    aspectRatio: ["16:9"],
    generateAudio: [false],
    webSearch: [false],
  };
}

function request(ports = basePorts(), pendingInputs) {
  return {
    capability: { module: { name: "@hypit/seedance", version: "1" }, name: "seedance-2-mini" },
    returns: { module: { name: "@hypit/generation", version: "1" }, name: "video-set" },
    constraints: { ports },
    ...(pendingInputs === undefined ? {} : { pendingInputs }),
  };
}

function invocation(ports = basePorts(), resources = {}) {
  return {
    command: {},
    need: request(ports),
    operation: "op_test",
    credentials: { apiKey: { secret: "sk-test" } },
    resources: {
      get: resources.get ?? (async () => undefined),
      put: resources.put ?? (async () => { throw new Error("unexpected put"); }),
    },
    reportProgress: async () => {},
    checkpoint: async () => {},
  };
}

async function captureEndpoint(fetcher) {
  const instance = createSeedanceH3Provider({
    instance: "seedance.h3-comfyui-max",
    pool: "seedance",
    apiKey,
    fetch: fetcher,
    pollIntervalMs: 5000,
  });
  let endpoint;
  await instance.install({
    registerImmediateEndpoint() { throw new Error("unexpected immediate endpoint"); },
    registerAsyncEndpoint(_id, _capability, _returns, handler) { endpoint = handler; },
  });
  assert.ok(endpoint);
  return endpoint;
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("start unpacks compileWireRequest and submits the H3 payload", async () => {
  let submission;
  let checkpoint;
  const endpoint = await captureEndpoint(async (url, init) => {
    assert.equal(url, "https://api.seedance.nz/v1/video/generations");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.authorization, "Bearer sk-test");
    submission = JSON.parse(init.body);
    return jsonResponse({ data: { task_id: "task_1" } });
  });
  const context = invocation();
  context.checkpoint = async (value) => { checkpoint = value; };

  const outcome = await endpoint.start(context);
  assert.equal(outcome.status, "pending");
  assert.deepEqual(outcome.handle, { id: "task_1" });
  assert.deepEqual(checkpoint.handle, { id: "task_1" });
  assert.deepEqual(submission, {
    model,
    prompt: "A teapot on a wooden table",
    seconds: "5",
    metadata: { resolution: "480p", ratio: "16:9" },
  });
});

test("uploads validated references, polls, and collects without leaking the API key", async () => {
  const calls = [];
  let uploadCount = 0;
  let pollCount = 0;
  let stored;
  const endpoint = await captureEndpoint(async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/v1/files/upload")) {
      uploadCount += 1;
      const file = init.body.get("file");
      assert.equal(file.type, uploadCount === 1 ? "image/png" : "audio/wav");
      assert.equal(file.name, uploadCount === 1 ? "reference.png" : "reference.wav");
      return jsonResponse({ url: `https://cdn.example.com/ref-${uploadCount}` });
    }
    if (init.method === "POST") return jsonResponse({ data: { task_id: "task_2" } });
    if (url.endsWith("/v1/video/generations/task_2")) {
      pollCount += 1;
      return pollCount === 1
        ? jsonResponse({ data: { status: "RUNNING" } })
        : jsonResponse({ data: { status: "SUCCESS", result_url: "https://cdn.example.com/out.mp4" } });
    }
    if (url === "https://cdn.example.com/out.mp4") {
      assert.equal(init.headers.authorization, undefined);
      return new Response(new Uint8Array([0, 0, 0, 24]), { headers: { "content-type": "video/mp4" } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const ports = {
    ...basePorts(),
    referenceImage: [{
      role: "image",
      artifact: { kind: "blob", resource: "res_image", size: png.byteLength, mediaType: "image/png" },
      fields: { personReference: false },
    }],
    referenceAudio: [{
      role: "audio",
      artifact: { kind: "blob", resource: "res_audio", size: wav.byteLength, mediaType: "audio/wav" },
    }],
  };
  const media = new Map([["res_image", png], ["res_audio", wav]]);
  const context = invocation(ports, {
    get: async (id) => media.get(id),
    put: async (bytes, mediaType) => {
      stored = { bytes, mediaType };
      return { kind: "blob", resource: "res_output", size: bytes.byteLength, mediaType };
    },
  });

  assert.equal((await endpoint.start(context)).status, "pending");
  const pending = await endpoint.poll({ ...context, handle: { id: "task_2" } });
  assert.equal(pending.status, "pending");
  assert.equal(pending.progress.phase, "running");
  const ready = await endpoint.poll({ ...context, handle: { id: "task_2" } });
  assert.equal(ready.status, "ready");
  const completed = await endpoint.collect({ ...context, handle: ready.handle });
  assert.equal(completed.status, "completed");
  assert.equal(stored.mediaType, "video/mp4");
  assert.equal(uploadCount, 2);

  const submission = calls.find((call) => call.init.method === "POST" && call.url.endsWith("/v1/video/generations"));
  assert.deepEqual(JSON.parse(submission.init.body).images, ["https://cdn.example.com/ref-1"]);
  assert.deepEqual(JSON.parse(submission.init.body).metadata.audio_urls, ["https://cdn.example.com/ref-2"]);
});

test("support checks reject incompatible and pending inputs before upload", () => {
  assert.equal(serviceSupport(request()).status, "supported");
  assert.match(serviceSupport(request({ ...basePorts(), firstFrame: [{}] })).reason, /first-frame/);
  assert.match(serviceSupport(request(basePorts(), [{ input: "lastFrame", role: "image" }])).reason, /last frame/);
  assert.match(serviceSupport(request({ ...basePorts(), generateAudio: [true] })).reason, /generate-audio/);
  assert.match(serviceSupport(request({ ...basePorts(), duration: [5.5] })).reason, /whole-second/);
  assert.match(serviceSupport(request({
    ...basePorts(),
    referenceImage: Array.from({ length: 10 }, () => ({})),
  })).reason, /at most 9/);
});

test("factory rejects models and scheduler values outside this H3 provider", () => {
  const options = { instance: "seedance", pool: "seedance", apiKey };
  assert.throws(() => createSeedanceH3Provider({ ...options, model: "another-model" }), /only supports/);
  assert.throws(() => createSeedanceH3Provider({ ...options, concurrency: 0 }), /concurrency/);
  assert.throws(() => createSeedanceH3Provider({ ...options, pollIntervalMs: 0 }), /pollIntervalMs/);
});

test("submission transport failures warn that the remote task may already exist", async () => {
  const endpoint = await captureEndpoint(async () => { throw new TypeError("timeout"); });
  await assert.rejects(endpoint.start(invocation()), /outcome is unknown.*may already exist/);
});

test("known submission rejections remain ordinary HTTP errors", async () => {
  const endpoint = await captureEndpoint(async () => jsonResponse({
    error: { code: "invalid_request", message: "bad prompt" },
  }, 400));
  await assert.rejects(endpoint.start(invocation()), /HTTP 400.*invalid_request/);
});

test("poll treats rate limits and server errors as retryable pending states", async () => {
  const endpoint = await captureEndpoint(async () => jsonResponse({ error: { code: "busy", message: "busy" } }, 429));
  const outcome = await endpoint.poll({ ...invocation(), handle: { id: "task_1" } });
  assert.equal(outcome.status, "pending");
  assert.equal(outcome.progress.phase, "poll-retry");
});

test("collect rejects a non-video result", async () => {
  const endpoint = await captureEndpoint(async () => new Response("not video", { headers: { "content-type": "text/plain" } }));
  await assert.rejects(endpoint.collect({
    ...invocation(),
    handle: { id: "task_1", url: "https://cdn.example.com/out.mp4" },
  }), /non-video/);
});
