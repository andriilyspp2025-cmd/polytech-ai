import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

// Lightweight SSR: Astro renders pages server-side, HTMX swaps HTML fragments.
// No React/Vue — just Astro components + htmx + a few lines of vanilla JS.
export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  server: { port: 4321, host: '127.0.0.1' },
  security: {
    // trust these Host headers so CSRF origin checks compare against the real host:port
    allowedDomains: [
      { hostname: 'localhost', port: '4321' },
      { hostname: '127.0.0.1', port: '4321' },
      { hostname: 'localhost' },   // default ports
      { hostname: 'polytech-ai.lpnu.ua' },   // production domain (exact host only, no wildcard)
    ],
  },
  vite: {
    ssr: { noExternal: ['htmx.org'] },
  },
});
