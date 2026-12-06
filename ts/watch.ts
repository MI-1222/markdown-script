import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

/** プロジェクトルート。`dist/` の一つ上を指す。 */
const ROOT_PATH = path.join(__dirname, '..');
const SRC_BASE_PATH = path.join(ROOT_PATH, 'src');
const TARGET_FILE = process.argv[2] || 'docs/index.md';
/** 連続した変更イベントをまとめる待ち時間 (ミリ秒)。 */
const DEBOUNCE_MS = 300;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let isBuilding = false;

/**
 * `dist/index.js` を子プロセスとして実行し、PDF を再生成する。
 * ビルド中に呼ばれた場合は、何もせずに戻る。
 */
function runBuild(): void {
  if (isBuilding) {
    console.log('[watch] ビルド中のため、スキップします。');
    return;
  }

  isBuilding = true;
  console.log(
    `\n[watch] 変更を検知しました。PDF をコンパイル中... (${new Date().toLocaleTimeString()})`,
  );

  const child = spawn(
    'node',
    [path.join(ROOT_PATH, 'dist/index.js'), TARGET_FILE],
    {
      stdio: 'inherit',
    },
  );

  child.on('close', (code) => {
    isBuilding = false;
    if (code === 0) {
      console.log('[watch] コンパイル完了。ファイルの変更を監視中...');
    } else {
      console.error(`[watch] コンパイル失敗 (終了コード: ${code})`);
    }
  });
}

/**
 * `src/` 以下の `.md` ファイルの変更を監視し、変更があるたびに PDF を再生成する。
 * 最初に 1 回ビルドする。監視対象のディレクトリが無い場合は、例外を投げる。
 */
function startWatching(): void {
  if (!fs.existsSync(SRC_BASE_PATH)) {
    throw new Error(
      `監視対象のディレクトリ ${SRC_BASE_PATH} が見つかりません。`,
    );
  }

  console.log(`[watch] 監視開始: ${SRC_BASE_PATH}`);
  console.log(`[watch] 対象ファイル: ${TARGET_FILE}`);
  console.log('[watch] .md ファイルの変更を監視中...\n');

  // 初回ビルド。
  runBuild();

  fs.watch(SRC_BASE_PATH, { recursive: true }, (eventType, filename) => {
    if (!filename || !filename.endsWith('.md')) return;

    // 連続した変更イベントをまとめる。
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      console.log(`[watch] 変更ファイル: ${filename}`);
      runBuild();
    }, DEBOUNCE_MS);
  });
}

/** 失敗の原因を標準エラー出力へ書き、終了コードを 1 にする。 */
function reportFailure(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`[watch] 監視の開始に失敗しました。${reason}`);
  process.exitCode = 1;
}

if (require.main === module) {
  try {
    startWatching();
  } catch (error) {
    reportFailure(error);
  }
}
