import { defineConfig } from 'vitest/config';

/** テストの設定。Chrome を起動しないテストだけを対象にし、結合テストは別に分ける。 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // モックとスタブはテストごとに元へ戻し、テスト間の状態の持ち越しを防ぐ。
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
