import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Pin the workspace root to this directory.
  //
  // Without this, a stray /Users/<you>/package-lock.json makes Next infer the
  // HOME directory as the workspace root. Chunk names then embed the relative
  // path — "Let's code/safari.ai/..." — and the apostrophe gets emitted with
  // two different encodings (%27 in some requests, a literal ' in others).
  // The module-registry keys stop matching, the client runtime can't resolve
  // its modules, and React silently never hydrates: the page server-renders
  // fine but every onClick is dead.
  turbopack: {
    root: path.resolve(__dirname),
  },
  reactStrictMode: true,
  // Emit .next/standalone (server.js + traced node_modules) for the container
  // image. `next start` and `npm run demo` keep working unchanged.
  output: "standalone",
};

export default nextConfig;
