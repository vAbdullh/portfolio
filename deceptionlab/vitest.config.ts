import { defineConfig } from 'vitest/config';

// css.postcss is pinned so Vite doesn't walk up and load the portfolio's Tailwind PostCSS config.
export default defineConfig({ css: { postcss: { plugins: [] } }, test: { include: ['test/**/*.test.ts'] } });
