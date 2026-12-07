import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import puppeteer from 'puppeteer';

/** プロジェクトルート。`dist/` の一つ上を指す。 */
const ROOT_PATH = path.join(__dirname, '..');
/** `src` ディレクトリのパス。 */
const SRC_BASE_PATH = path.join(ROOT_PATH, 'src');
/** `output` ディレクトリのパス。 */
const OUTPUT_DIR = path.join(SRC_BASE_PATH, 'output');
/** `fonts` ディレクトリのパス。 */
const FONTS_DIR = path.join(ROOT_PATH, 'fonts');

/** 差分行の種類を表す型。 */
type DiffLineType = 'add' | 'delete' | 'header' | 'chunk' | 'normal';

/** パースされた差分行の情報。 */
interface ParsedDiffLine {
  type: DiffLineType;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
}

/**
 * HTML の特殊文字をエスケープする。
 *
 * HTML ファイルに埋め込んでも問題ないようにする。
 *
 * @param str エスケープ対象の文字列。
 * @returns エスケープ後の文字列。
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * `git diff` の生テキストを取得する。
 * 引数や環境変数から比較対象のコミットを指定できる。
 * 取得に失敗した場合は、エラーを出力して空文字列を返す。
 *
 * @param beforeSha 比較元のコミットハッシュ。
 * @param afterSha 比較先のコミットハッシュ。
 * @param targetPath 差分を抽出する対象パス。
 * @returns 差分テキスト。
 */
export function getGitDiff(
  beforeSha?: string,
  afterSha: string = 'HEAD',
  targetPath: string = 'src',
): string {
  let baseCommit = beforeSha;

  // beforeSha が未指定、または初回コミット (空ハッシュ) の場合は直前のコミットを使用する。
  if (!baseCommit || /^0+$/.test(baseCommit)) {
    try {
      baseCommit = execFileSync('git', ['rev-parse', 'HEAD~1'], {
        encoding: 'utf8',
      }).trim();
    } catch {
      // 過去のコミットが存在しない (初回コミット) 場合は、空ツリーのハッシュを動的に取得する。
      try {
        baseCommit = execFileSync(
          'git',
          ['hash-object', '-t', 'tree', '/dev/null'],
          {
            encoding: 'utf8',
          },
        ).trim();
      } catch {
        baseCommit = '';
      }
    }
  }

  /**
   * git から差分を取得するときに、実際に使う引数。
   *
   * `baseCommit` が存在する場合は `git diff` を使う。
   * 存在しない場合は `git diff-tree` を使う。
   * シェルを経由しないため、パスやハッシュに空白や記号が含まれても壊れない。
   */
  const gitArgs = baseCommit
    ? ['diff', `${baseCommit}..${afterSha}`, '--', targetPath]
    : ['diff-tree', '--root', '-p', afterSha, '--', targetPath];
  console.log(`実行するコマンド: git ${gitArgs.join(' ')}`);

  try {
    return execFileSync('git', gitArgs, { encoding: 'utf8' });
  } catch (error) {
    console.error('git diff の取得に失敗しました。', error);
    return '';
  }
}

/**
 * Unified diff の各行をパースする。
 *
 * @param rawDiff 生の diff 文字列。
 * @returns パースされた行の配列。
 */
function parseDiffLines(rawDiff: string): ParsedDiffLine[] {
  /** 行ごとに分解された diff。 */
  const lines = rawDiff.split(/\r?\n/);
  /** パース結果を格納する配列。 */
  const result: ParsedDiffLine[] = [];

  /** diff の現在の行番号 (変更前)。 */
  let currentOldLine = 0;
  /** diff の現在の行番号 (変更後)。 */
  let currentNewLine = 0;

  for (const line of lines) {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      result.push({
        type: 'header',
        oldLineNumber: null,
        newLineNumber: null,
        text: line,
      });
    } else if (line.startsWith('@@')) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match && match[1] && match[2]) {
        currentOldLine = parseInt(match[1], 10);
        currentNewLine = parseInt(match[2], 10);
      }
      result.push({
        type: 'chunk',
        oldLineNumber: null,
        newLineNumber: null,
        text: line,
      });
    } else if (line.startsWith('+')) {
      result.push({
        type: 'add',
        oldLineNumber: null,
        newLineNumber: currentNewLine,
        text: line,
      });
      currentNewLine++;
    } else if (line.startsWith('-')) {
      result.push({
        type: 'delete',
        oldLineNumber: currentOldLine,
        newLineNumber: null,
        text: line,
      });
      currentOldLine++;
    } else {
      result.push({
        type: 'normal',
        oldLineNumber: currentOldLine || null,
        newLineNumber: currentNewLine || null,
        text: line,
      });
      if (currentOldLine) currentOldLine++;
      if (currentNewLine) currentNewLine++;
    }
  }

  return result;
}

/**
 * 差分情報を整形した HTML ドキュメントを生成する。
 *
 * @param rawDiff 生の diff 文字列。
 * @param title ページのタイトル。
 * @param metaInfo 付加メタデータ (コミット情報など)。
 * @returns HTML 文字列。
 */
export function generateDiffHtml(
  rawDiff: string,
  title: string = 'Script Changes Diff',
  metaInfo?: {
    beforeSha?: string | undefined;
    afterSha?: string | undefined;
    commitMessage?: string | undefined;
  },
): string {
  const parsedLines = parseDiffLines(rawDiff);

  const rowsHtml = parsedLines
    .map((line) => {
      const oldNumStr =
        line.oldLineNumber !== null ? String(line.oldLineNumber) : '';
      const newNumStr =
        line.newLineNumber !== null ? String(line.newLineNumber) : '';
      const escapedContent = escapeHtml(line.text);

      return `
        <tr class="diff-line diff-line-${line.type}">
          <td class="line-num old-num">${oldNumStr}</td>
          <td class="line-num new-num">${newNumStr}</td>
          <td class="line-code"><code>${escapedContent}</code></td>
        </tr>`;
    })
    .join('\n');

  const metaHtml = metaInfo
    ? `
      <div class="diff-meta">
        <div><strong>Commit:</strong> ${escapeHtml(metaInfo.commitMessage || 'N/A')}</div>
        <div><strong>Range:</strong> <code>${escapeHtml(metaInfo.beforeSha?.slice(0, 7) || 'prev')}</code> .. <code>${escapeHtml(metaInfo.afterSha?.slice(0, 7) || 'HEAD')}</code></div>
        <div><strong>Generated at:</strong> ${new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</div>
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(title)}</title>
  <style>
    @font-face {
      font-family: 'Noto Sans JP';
      src: url("${pathToFileURL(path.join(FONTS_DIR, 'NotoSansJP-Regular.ttf')).href}") format('truetype');
      font-weight: 400;
      font-style: normal;
    }
    @font-face {
      font-family: 'Noto Sans JP';
      src: url("${pathToFileURL(path.join(FONTS_DIR, 'NotoSansJP-Bold.ttf')).href}") format('truetype');
      font-weight: 700;
      font-style: normal;
    }
    @page {
      size: A4 portrait;
      margin: 15mm 10mm 15mm 10mm;
    }
    body {
      font-family: "Noto Sans JP", -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 0;
      color: #24292f;
      background-color: #ffffff;
      font-size: 11px;
    }
    .header-container {
      margin-bottom: 12px;
      padding-bottom: 8px;
      border-bottom: 1px solid #d0d7de;
    }
    h1 {
      font-size: 16px;
      margin: 0 0 6px 0;
      color: #0969da;
    }
    .diff-meta {
      font-size: 10px;
      color: #57601a;
      line-height: 1.5;
    }
    .diff-meta code {
      background: #f6f8fa;
      padding: 2px 4px;
      border-radius: 3px;
      font-family: "Noto Sans JP", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
    }
    table.diff-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-family: "Noto Sans JP", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
      font-size: 10px;
      line-height: 1.4;
    }
    /* code タグのブラウザ既定スタイル (monospace) による上書きを防ぎ、フォントを適用する。 */
    table.diff-table code,
    .line-code code {
      font-family: "Noto Sans JP", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
    }
    .diff-table td {
      padding: 1px 4px;
      vertical-align: top;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .line-num {
      width: 32px;
      text-align: right;
      color: #8c959f;
      user-select: none;
      border-right: 1px solid #e1e4e8;
      font-size: 9px;
    }
    .old-num {
      padding-right: 4px;
    }
    .new-num {
      padding-right: 6px;
    }
    .line-code {
      padding-left: 8px;
    }
    /* 行種別のスタイル。 */
    .diff-line-header {
      background-color: #f6f8fa;
      color: #24292f;
      font-weight: bold;
      border-top: 1px solid #d0d7de;
      border-bottom: 1px solid #d0d7de;
    }
    .diff-line-chunk {
      background-color: #ddf4ff;
      color: #0969da;
      font-weight: 600;
    }
    .diff-line-add {
      background-color: #e6ffec;
      color: #1a7f37;
    }
    .diff-line-delete {
      background-color: #ffebe9;
      color: #cf222e;
    }
    .diff-line-normal {
      background-color: #ffffff;
      color: #24292f;
    }
    .no-diff {
      padding: 24px;
      text-align: center;
      color: #57601a;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <div class="header-container">
    <h1>${escapeHtml(title)}</h1>
    ${metaHtml}
  </div>
  ${
    parsedLines.length > 0
      ? `<table class="diff-table"><tbody>${rowsHtml}</tbody></table>`
      : '<div class="no-diff">差分はありませんでした。</div>'
  }
</body>
</html>`;
}

/**
 * 差分 HTML ファイルを Puppeteer で PDF にエクスポートする。
 * 失敗した場合も、ブラウザは閉じる。
 *
 * @param diffHtmlPath 生成した差分 HTML ファイルの絶対パス。
 * @param outputPdfPath 出力先 PDF ファイルの絶対パス。
 */
export async function exportDiffPdf(
  diffHtmlPath: string,
  outputPdfPath: string,
): Promise<void> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(diffHtmlPath).href, {
      waitUntil: 'networkidle0',
    });
    await page.evaluateHandle('document.fonts.ready');

    await page.pdf({
      path: outputPdfPath,
      format: 'A4',
      margin: { top: '15mm', bottom: '15mm', left: '10mm', right: '10mm' },
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `
        <div style="width:100%;text-align:center;font-size:9px;color:#8c959f;font-family:sans-serif;">
          <span class="pageNumber"></span> / <span class="totalPages"></span>
        </div>`,
    });
    console.log(`差分 PDF の生成に成功: ${outputPdfPath}`);
  } finally {
    await browser.close();
  }
}

/**
 * 差分を取得し、生ファイル (`diff.diff`)、整形 HTML (`diff.html`)、整形 PDF (`diff.pdf`) を生成する。
 *
 * @param options 比較対象のコミット、対象パス、出力先ディレクトリ、コミットメッセージ。
 * @returns 差分テキストと、生成したファイルのパス。
 */
export async function generateDiffArtifacts(options?: {
  beforeSha?: string | undefined;
  afterSha?: string | undefined;
  targetPath?: string | undefined;
  outputDir?: string | undefined;
  commitMessage?: string | undefined;
}): Promise<{ diffText: string; diffFilePath: string; diffPdfPath: string }> {
  const targetDir = options?.outputDir || OUTPUT_DIR;
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const rawDiff = getGitDiff(
    options?.beforeSha,
    options?.afterSha,
    options?.targetPath || 'src',
  );

  // 生の diff ファイルを保存する。
  const diffFilePath = path.join(targetDir, 'diff.diff');
  fs.writeFileSync(diffFilePath, rawDiff, 'utf8');
  console.log(`差分ファイルの書き出しに成功: ${diffFilePath}`);

  // 整形 HTML と PDF を生成する。
  const diffHtml = generateDiffHtml(rawDiff, '台本 変更差分レポート', {
    beforeSha: options?.beforeSha,
    afterSha: options?.afterSha,
    commitMessage: options?.commitMessage,
  });

  const diffHtmlPath = path.join(targetDir, 'diff.html');
  fs.writeFileSync(diffHtmlPath, diffHtml, 'utf8');

  const diffPdfPath = path.join(targetDir, 'diff.pdf');
  await exportDiffPdf(diffHtmlPath, diffPdfPath);

  return { diffText: rawDiff, diffFilePath, diffPdfPath };
}

// CLI から直接呼び出された場合のハンドリング。
if (require.main === module) {
  const beforeSha = process.argv[2] || process.env.BEFORE_SHA;
  const afterSha = process.argv[3] || process.env.AFTER_SHA || 'HEAD';
  const commitMessage = process.env.COMMIT_MESSAGE;

  generateDiffArtifacts({ beforeSha, afterSha, commitMessage }).catch(
    (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`差分 PDF の生成に失敗しました。${reason}`);
      process.exitCode = 1;
    },
  );
}
