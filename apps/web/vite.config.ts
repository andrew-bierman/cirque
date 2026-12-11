import { URL, fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.VITE_API_URL || process.env.VITE_API_URL || "http://127.0.0.1:8787";

  return {
    plugins: [
      cloudflare({ viteEnvironment: { name: "ssr" } }),
      tanstackStart(),
      react(),
      tailwindcss(),
    ],
    optimizeDeps: {
      exclude: ["maplibre-gl"],
    },
    environments: {
      client: {
        build: {
          rollupOptions: {
            output: {
              manualChunks(id) {
                if (
                  id.includes("/node_modules/react/") ||
                  id.includes("/node_modules/react-dom/") ||
                  id.includes("/node_modules/scheduler/")
                ) {
                  return "react-vendor";
                }
                if (id.includes("/node_modules/recharts/")) {
                  return "recharts";
                }
                if (id.includes("/node_modules/maplibre-gl/")) {
                  return "maplibre-gl";
                }
                if (
                  id.includes("/node_modules/@tanstack/") &&
                  !id.includes("/node_modules/@tanstack/react-start") &&
                  !id.includes("/node_modules/@tanstack/start-")
                ) {
                  return "tanstack";
                }
                return undefined;
              },
            },
          },
        },
      },
    },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: {
      port: 5173,
      proxy: {
        "/v1": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
