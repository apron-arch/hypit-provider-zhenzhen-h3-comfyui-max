import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_IMAGE_BYTES,
  parseTask,
  referenceExtension,
  referenceMediaType,
  toSeedancePayload,
  validateReferenceMedia,
} from "../dist/translate.js";

const model = "minimax-h3-comfyui-max";

test("translates text-to-video requests", () => {
  assert.deepEqual(toSeedancePayload({
    prompt: "A green teapot rotates slowly on a wooden table",
    duration: 5,
    resolution: "480p",
    ratio: "16:9",
    audio: false,
  }, model), {
    model,
    prompt: "A green teapot rotates slowly on a wooden table",
    seconds: "5",
    metadata: { resolution: "480p", ratio: "16:9" },
  });
});

test("translates reference images and audio in the documented order", () => {
  const payload = toSeedancePayload({
    prompt: "<Picture 1> keeps the same person",
    duration: 6,
    resolution: "720p",
    ratio: "9:16",
    references: [
      { url: "https://example.com/first.png", person: true },
      { url: "https://example.com/second.png", person: false },
    ],
    audioReferences: ["https://example.com/voice.wav"],
  }, model);
  assert.equal(payload.seconds, "6");
  assert.deepEqual(payload.metadata, {
    resolution: "768p",
    ratio: "9:16",
    audio_urls: ["https://example.com/voice.wav"],
  });
  assert.deepEqual(payload.images, [
    "https://example.com/first.png",
    "https://example.com/second.png",
  ]);
});

test("rejects unsupported duration, ratio, resolution and reference limits", () => {
  const base = { prompt: "test", duration: 5, resolution: "480p", ratio: "16:9" };
  assert.throws(() => toSeedancePayload({ ...base, duration: 2 }, model), /3 to 15/);
  assert.throws(() => toSeedancePayload({ ...base, ratio: "1:1" }, model), /does not render/);
  assert.throws(() => toSeedancePayload({ ...base, resolution: "4k" }, model), /does not render/);
  assert.throws(() => toSeedancePayload({
    ...base,
    references: Array.from({ length: 10 }, (_, i) => `https://example.com/${i}.png`),
  }, model), /at most 9/);
  assert.throws(() => toSeedancePayload({
    ...base,
    audioReferences: Array.from({ length: 4 }, (_, i) => `https://example.com/${i}.mp3`),
  }, model), /at most 3/);
});

test("rejects author semantics that H3 cannot preserve", () => {
  const base = { prompt: "test", duration: 5, resolution: "480p", ratio: "16:9" };
  assert.throws(() => toSeedancePayload({ ...base, firstFrame: "https://example.com/first.png" }, model), /no first-frame/);
  assert.throws(() => toSeedancePayload({ ...base, lastFrame: "https://example.com/last.png" }, model), /last frame/);
  assert.throws(() => toSeedancePayload({ ...base, videoReferences: ["https://example.com/ref.mp4"] }, model), /reference video/);
  assert.throws(() => toSeedancePayload({ ...base, search: true }, model), /web search/);
  assert.throws(() => toSeedancePayload({ ...base, audio: true }, model), /generate-audio/);
  assert.throws(() => toSeedancePayload({ ...base, references: ["http://example.com/ref.png"] }, model), /public HTTPS/);
  assert.throws(() => toSeedancePayload(base, "another-model"), /only supports/);
});

test("validates reference file signatures and size limits", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
  assert.equal(referenceMediaType(png), "image/png");
  assert.equal(referenceMediaType(wav), "audio/wav");
  assert.deepEqual(validateReferenceMedia(png), { mediaType: "image/png", size: png.byteLength });
  assert.throws(() => referenceMediaType(new Uint8Array([1, 2, 3])), /PNG, JPEG, WebP, MP3 or WAV/);
  const oversizedPng = new Uint8Array(MAX_IMAGE_BYTES + 1);
  oversizedPng.set(png);
  assert.throws(() => validateReferenceMedia(oversizedPng), /at most/);
  assert.equal(referenceExtension("image/png"), "png");
  assert.equal(referenceExtension("image/jpeg"), "jpg");
  assert.equal(referenceExtension("image/webp"), "webp");
  assert.equal(referenceExtension("audio/mpeg"), "mp3");
  assert.equal(referenceExtension("audio/wav"), "wav");
  assert.throws(() => referenceExtension("text/plain"), /no upload extension/);
});

test("parses successful, pending and failed task responses", () => {
  assert.deepEqual(parseTask({
    code: "success",
    data: { task_id: "task_1", status: "SUCCESS", result_url: "https://example.com/out.mp4" },
  }), { status: "ready", url: "https://example.com/out.mp4" });
  assert.deepEqual(parseTask({ id: "task_2", status: "in_progress" }), {
    status: "pending", phase: "in_progress",
  });
  assert.deepEqual(parseTask({
    data: { status: "FAILURE", error: { code: "bad", message: "bad request" } },
  }), { status: "failed", code: "bad", message: "bad request" });
});

test("fails closed on unknown task states and missing result URLs", () => {
  assert.throws(() => parseTask({ status: "UNKNOWN" }), /unknown task state/);
  assert.throws(() => parseTask({ status: "SUCCESS" }), /without a video URL/);
});
