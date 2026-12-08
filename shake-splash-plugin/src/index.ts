import { definePlugin, validatePluginManifest } from "@orahako/sdk"
import manifest from "../manifest.json"
import { registerShakeSplash } from "./splash-overlay"

export default definePlugin({
  manifest: validatePluginManifest(manifest),
  inject: ["slots", "router"] as const,
  optionalInject: ["motion", "haptics", "appearance"] as const,
  apply(ctx) {
    const dispose = registerShakeSplash(ctx)
    ctx.effect(() => dispose)
  },
})
