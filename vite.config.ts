import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 8080,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
