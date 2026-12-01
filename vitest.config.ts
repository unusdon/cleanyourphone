import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
      exclude: [
        // Type-only modules have no runtime to cover.
        'packages/catalog/src/types.ts',
        'packages/*/src/index.ts',
        // Thin shells over tested logic: argument plumbing, process exit codes
        // and terminal prompts. The logic they call is covered directly in
        // args.ts, select.ts, render.ts and the engine.
        'packages/catalog/src/**/*.cli.ts',
        'packages/cli/src/main.ts',
        // The Electron main process and the DOM-writing half of the window are
        // covered by the smoke test, which boots a real Electron instance. The
        // decisions they act on are all in view-model.ts, tested directly.
        'apps/desktop/src/main/**',
        'apps/desktop/src/renderer/renderer.ts',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 85,
        statements: 90,
      },
    },
  },
});
