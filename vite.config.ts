import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Adds a Content-Security-Policy to the built page (GitHub Pages can't send headers). If an
 * injected script ever ran, it could only talk to the API and scul.org.
 */
function csp(apiUrl: string): Plugin {
  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${new URL(apiUrl).origin} https://scul.org`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "csp",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: policy },
        injectTo: "head-prepend",
      },
    ],
  };
}

export default defineConfig(({ command, mode }) => {
  const apiUrl = loadEnv(mode, process.cwd()).VITE_API_URL;
  if (command === "build" && !apiUrl?.startsWith("https://")) {
    throw new Error("Set VITE_API_URL to the API's https:// address (README → Setup)");
  }
  return {
    plugins: [react(), ...(apiUrl ? [csp(apiUrl)] : [])],
    server: { port: 5173, strictPort: true },
  };
});
