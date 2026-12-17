import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// codmunity's French dictionary has no CORS header: serve it from our own origin
// (same rewrite as in vercel.json for production). Used by the admin import (src/admin/codmunity.js).
const codmunityProxy = {
  '/codmunity-i18n': {
    target: 'https://codmunity.gg',
    changeOrigin: true,
    rewrite: p => p.replace(/^\/codmunity-i18n/, '/api/public/i18n'),
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: '/',
  server: { proxy: codmunityProxy },
  preview: { proxy: codmunityProxy },
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
});
