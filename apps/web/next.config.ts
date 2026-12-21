import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
    root: path.resolve(__dirname, "../.."),
  },
  serverExternalPackages: ["better-sqlite3"],
  output: "standalone",
  outputFileTracingRoot: path.resolve(__dirname, "../.."),
  experimental: {
    isrFlushToDisk: process.env.CUE_DESKTOP_BUILD !== "1",
  },
};

export default nextConfig;
