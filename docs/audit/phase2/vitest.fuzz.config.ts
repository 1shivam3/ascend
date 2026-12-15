import { defineConfig } from 'vitest/config';
import path from 'path';
export default defineConfig({
  test: { environment: 'node', globals: true, testTimeout: 30000,
    include: ['docs/audit/phase2/fuzz.test.ts'], setupFiles: ['./tests/setup-i18n.ts'] },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, '../../../src') } },
});
