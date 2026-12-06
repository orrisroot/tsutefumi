import { builtinModules } from "node:module";
import { defineConfig } from "vite";

const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)]);

export default defineConfig({
  publicDir: false,
  ssr: {
    noExternal: true,
    target: "node",
  },
  build: {
    outDir: "dist/server",
    emptyOutDir: true,
    ssr: "src/server/index.ts",
    target: "node26",
    sourcemap: true,
    rolldownOptions: {
      external: (id) => nodeBuiltins.has(id),
      output: {
        entryFileNames: "index.mjs",
      },
    },
  },
});
