import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Local API + harness MCP server. `BIF_API_URL` points the dev server at another instance (a copy on another port). */
const API = process.env.BIF_API_URL ?? 'http://127.0.0.1:4317';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: API },
      '/mcp': { target: API },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
