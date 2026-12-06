import { defineConfig } from 'vitest/config';

/**
 * テストの設定。
 *
 * - `unit`: Chrome を起動しない通常のテスト。
 * - `integration`: Chrome を起動して PDF を生成する結合テスト。制限時間を長くしている。
 */
export default defineConfig({
  test: {
    environment: 'node',
    // モックとスタブはテストごとに元へ戻し、テスト間の状態の持ち越しを防ぐ。
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/integration/**', '**/node_modules/**'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          testTimeout: 120_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
