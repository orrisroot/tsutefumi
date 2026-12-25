import { readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

interface PackageMetadata {
  version?: string;
  homepage?: string;
  repository?: string | { url?: string };
}

function readPackageMetadata(): { version: string; repoUrl: string } {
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
    repoUrl,
  };
}

function normalizeDevBasePath(raw?: string): string {
  const trimmed = (raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}` : "";
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, ".", "");
  const backendOrigin = env.VITE_BACKEND_ORIGIN || `http://127.0.0.1:${env.PORT || "8000"}`;
  const devBasePath = normalizeDevBasePath(env.BASE_PATH);
  const apiProxyPrefix = `${devBasePath}/api`;
  const appMeta = readPackageMetadata();

  return {
    // Emit relative asset paths in production builds so a single dist/client bundle works
    // at "/", behind prefix-stripping proxies, or under any runtime BASE_PATH without rebuild.
    base: command === "build" ? "./" : devBasePath ? `${devBasePath}/` : "/",
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(appMeta.version),
      __APP_REPO_URL__: JSON.stringify(appMeta.repoUrl),
    },
    build: {
      outDir: "dist/client",
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                // The React runtime changes far less often than app code; a separate
                // chunk stays cached across app releases. Exact package names keep
                // react-markdown and other react-* packages out of this chunk.
                name: "react-vendor",
                test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              },
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        [apiProxyPrefix]: {
          target: backendOrigin,
          // Preserve the browser's Host so same-origin WebSocket upgrades pass the API check.
          changeOrigin: false,
          ws: true,
        },
      },
    },
  };
});
