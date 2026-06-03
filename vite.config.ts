import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "esnext",
    minify: "esbuild",
    outDir: "dist",
    emptyOutDir: true,
  },
  base: "./",
});
