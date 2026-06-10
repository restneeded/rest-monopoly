import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Phase 27: bundle splitting for faster initial load.
//
// Before Phase 27 the entire app shipped as one ~3.4MB JS file (everything
// from React/three/drei/rapier/socket.io plus all gameplay code). Three.js
// alone is ~600KB after gzip — there is no reason to ship it before the
// player has even joined a lobby. This config splits the bundle into a
// handful of cacheable chunks:
//
//   - vendor-react        React + ReactDOM + JSX runtime (~50KB gz)
//   - vendor-three        three core (~200KB gz)
//   - vendor-three-r3f    @react-three/fiber + drei (~100KB gz)
//   - vendor-three-rapier rapier physics + react binding (~250KB gz)
//   - vendor-net          socket.io-client (~25KB gz)
//   - app                 our code, split further by React.lazy at runtime
//
// Combined with React.lazy on GameCanvas / WinCelebration / Phase15Panels,
// the lobby+landing path now downloads a fraction of the previous bundle.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2020",
    // Phase 27: disable modulePreload links for lazy chunks. By default vite
    // emits <link rel="modulepreload"> for every chunk in the graph including
    // lazy ones — that defeats React.lazy because the browser eagerly fetches
    // three.js / rapier on landing. Disabling globally means the browser only
    // requests each chunk when the dynamic import actually fires.
    modulePreload: false,
    cssCodeSplit: true,
    minify: "esbuild",
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: (id: string) => {
          // Phase 46.1: Vite's preload helper is shared by every chunk that
          // performs a dynamic import. Left to Rollup it gets colocated into
          // vendor-r3f, so the landing entry statically imported vendor-r3f
          // (and, hoisted transitively, vendor-three) just to reach the
          // helper. Pin it to its own tiny chunk instead.
          if (id.includes("vite/preload-helper")) return "preload-helper";
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/") || id.includes("react/jsx-runtime")) {
            return "vendor-react";
          }
          if (id.includes("/@react-three/rapier") || id.includes("/@dimforge/rapier")) {
            return "vendor-rapier";
          }
          // Phase 44: postprocessing stack in its own chunk — only fetched
          // when the lazy GameCanvas graph loads, never on landing.
          if (id.includes("/@react-three/postprocessing") || id.includes("/postprocessing/")) {
            return "vendor-postfx";
          }
          if (id.includes("/@react-three/fiber") || id.includes("/@react-three/drei")) {
            return "vendor-r3f";
          }
          if (id.includes("/three/") || id.endsWith("/three") || id.includes("/three.module")) {
            return "vendor-three";
          }
          // Phase 46.1: include socket.io's transitive deps (parsers,
          // component-emitter, debug/ms). They used to fall through to the
          // "vendor" catch-all, which also holds three-dependent packages —
          // chaining the landing entry → vendor-net → vendor → vendor-three.
          if (
            id.includes("/socket.io-client/") ||
            id.includes("/engine.io-client/") ||
            id.includes("/engine.io-parser/") ||
            id.includes("/socket.io-parser/") ||
            id.includes("/@socket.io/") ||
            id.includes("/node_modules/debug/") ||
            id.includes("/node_modules/ms/")
          ) {
            return "vendor-net";
          }
          return "vendor";
        },
      },
    },
  },
});
