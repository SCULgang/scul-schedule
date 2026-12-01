import { defineConfig, type Plugin } from "vite";

/**
 * Copies the built page to where scul.org sends pilots back. GitHub Pages serves
 * auth/callback.html at /auth/callback without a redirect.
 */
function authCallback(): Plugin {
  return {
    name: "auth-callback",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const page = bundle["index.html"];
      if (page?.type !== "asset") throw new Error("index.html wasn't built");
      this.emitFile({ type: "asset", fileName: "auth/callback.html", source: page.source });
    },
  };
}

export default defineConfig({ plugins: [authCallback()] });
