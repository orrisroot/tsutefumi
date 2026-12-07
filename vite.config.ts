import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

interface PackageMetadata {
  version?: string;
  license?: string;
  homepage?: string;
  repository?: string | { url?: string };
}

function readPackageMetadata(): { version: string; license: string; repoUrl: string } {
  const pkg = JSON.parse(
    readFileSync(new URL("./package.json", import.meta.url), "utf-8"),
  ) as PackageMetadata;
  const rawRepo =
    pkg.homepage ||
    (typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url) ||
    "https://github.com/orrisroot/tsutefumi";
  const repoUrl = rawRepo
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");

  return {
    version: pkg.version || "0.0.0",
    license: pkg.license || "MIT",
    repoUrl,
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backendOrigin = env.VITE_BACKEND_ORIGIN || `http://127.0.0.1:${env.PORT || "8000"}`;
  const appMeta = readPackageMetadata();

  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(appMeta.version),
      __APP_LICENSE__: JSON.stringify(appMeta.license),
      __APP_REPO_URL__: JSON.stringify(appMeta.repoUrl),
    },
    build: {
      outDir: "dist/client",
      emptyOutDir: true,
    },
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: backendOrigin,
          changeOrigin: true,
        },
      },
    },
  };
});
