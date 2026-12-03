import {
  createRuntimeEndpointAdapterFacet, runtimeConfigCredentialRef, runtimeConfigExact,
  runtimeConfigObject, runtimeConfigPositiveInteger, runtimeConfigString,
} from "@hypit/runtime-local/extension";
import { createSeedanceH3Provider, providerModule } from "./provider.js";

export default {
  format: "hypit.package@1" as const,
  facets: [createRuntimeEndpointAdapterFacet({
    use: providerModule.name,
    activate(context) {
      const config = runtimeConfigObject(context.config, "Seedance H3 ComfyUI Max");
      runtimeConfigExact(config, ["baseUrl", "model", "apiKey", "concurrency", "pollIntervalMs"],
        "Seedance H3 ComfyUI Max");
      const apiKey = runtimeConfigCredentialRef(config.apiKey, "Seedance H3 ComfyUI Max apiKey");
      if (!apiKey || !context.pool) throw new Error("Seedance H3 ComfyUI Max requires apiKey and pool");
      const baseUrl = runtimeConfigString(config.baseUrl, "baseUrl");
      const model = runtimeConfigString(config.model, "model");
      return { endpoint: createSeedanceH3Provider({
        instance: context.instance, pool: context.pool, apiKey,
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(model === undefined ? {} : { model }),
        concurrency: runtimeConfigPositiveInteger(config.concurrency, "concurrency") ?? 1,
        pollIntervalMs: runtimeConfigPositiveInteger(config.pollIntervalMs, "pollIntervalMs") ?? 5_000,
      }) };
    },
  })],
};
