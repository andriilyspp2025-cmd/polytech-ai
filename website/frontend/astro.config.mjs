import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import node from '@astrojs/node';

// Lightweight SSR: Astro renders pages server-side, HTMX swaps HTML fragments.
// Default target = Cloudflare Workers; set ASTRO_ADAPTER=node for Docker/Node.
const adapter =
  process.env.ASTRO_ADAPTER === 'node'
    ? node({ mode: 'standalone' })
    : cloudflare();

export default defineConfig({
  output: 'server',
  adapter,
  server: { port: 4321, host: '127.0.0.1' },
  security: {
    // trust these Host headers so CSRF origin checks compare against the real host:port
    allowedDomains: [
      { hostname: 'localhost', port: '4321' },
      { hostname: '127.0.0.1', port: '4321' },
      { hostname: 'localhost' },   // default ports
      { hostname: 'polytech-ai.lpnu.ua' },   // production domain (exact host only, no wildcard)
      { hostname: 'polytech-ai-voice-test.2007andrii-lys.workers.dev' },
    ],
  },
  vite: {
    // bake BACKEND_URL into the bundle at build time (Workers have no runtime process.env unless flagged)
    define: {
      'process.env.BACKEND_URL': JSON.stringify(process.env.BACKEND_URL || 'http://localhost:3000'),
      'import.meta.env.BACKEND_URL': JSON.stringify(process.env.BACKEND_URL || 'http://localhost:3000'),
    },
  },
});
