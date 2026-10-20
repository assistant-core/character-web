import { defineConfig } from "vite"

export default defineConfig({
  build: {
    target: "es2022",
    // three.js is most of the bundle; keep it in its own long-cached chunk.
    rollupOptions: {
      output: { manualChunks: (id) => (id.includes("node_modules/three/") ? "three" : undefined) },
    },
  },
})
