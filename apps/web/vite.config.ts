import { defineConfig, type Plugin } from 'vite';

/**
 * Privacy guard. Google's MediaPipe runtime sends a small usage-telemetry request
 * (POST odml.pa.googleapis.com/v1/log) while running. Camera frames are not part of
 * the app's own network use, but we do not want any third-party traffic at all, so the
 * production build ships a Content-Security-Policy that only allows same-origin requests.
 * Everything the app needs (model, WASM, scripts) is served from the same origin.
 */
function blockThirdPartyRequests(): Plugin {
  return {
    name: 'gazeprompter-block-third-party-requests',
    apply: 'build',
    transformIndexHtml(html) {
      const csp = `<meta http-equiv="Content-Security-Policy" content="connect-src 'self' blob: data:" />`;
      return html.replace('<head>', `<head>\n    ${csp}`);
    },
  };
}

// `base: './'` makes every asset URL relative, so the build works from any path
// (e.g. https://<user>.github.io/gaze-prompter/) without hard-coding the repo name.
export default defineConfig({
  base: './',
  plugins: [blockThirdPartyRequests()],
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: true,
  },
});
