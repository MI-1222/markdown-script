import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import puppeteer from 'puppeteer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 本物の CLI (`ts/index.ts` のコンパイル結果) を一時ディレクトリで実行し、
 * 生成した PDF のページ数と、ページごとの文字を検査する結合テスト。
 *
 * ソースは `dist/` の一つ上をルートとみなすため、一時ディレクトリにルートの構成
 * (`dist/`、`src/`、`styles.css`、`fonts/`、`node_modules/`) を作って実行する。
 * Chrome を起動するため、通常のテストとは別のプロジェクト (`npm run test:integration`) として扱う。
 *
 * Chrome が無い環境では、手元の実行に限りスキップする (実行結果に `skipped` の件数が出る)。
 * 環境変数 `CI` が設定されている場合はスキップせず、Chrome が無ければ失敗させる。
 * CI で Chrome の導入が壊れても、テストが成功したように見えるのを防ぐためである。
 */

/** このリポジトリのルート。 */
const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..');

/** 表の見出し行の文字。台本の本文には使わない。 */
const HEADER_LABELS = ['スライド', '話し手', '進行', 'ト書き'];

/** Puppeteer が使う Chrome の実行ファイルが存在するかどうか。 */
const isChromeAvailable = fs.existsSync(puppeteer.executablePath());

/** 手元で Chrome が無い場合だけ、結合テストをスキップする。 */
const shouldSkip = !isChromeAvailable && !process.env['CI'];

/** 一時ルート。テスト全体で 1 つ作る。 */
let tempRoot = '';

/** PDF を読み取った結果。ページごとの文字を持つ。 */
interface PdfPages {
  pageCount: number;
  /** 各ページの文字を、空白で連結した文字列。 */
  pageTexts: string[];
}

/** PDF のバイト列から、ページ数とページごとの文字を読み取る。 */
async function readPdf(pdfPath: string): Promise<PdfPages> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const loadingTask = pdfjs.getDocument({ data, verbosity: 0 });
  const document = await loadingTask.promise;
  const pageTexts: string[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    pageTexts.push(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        // 文字ごとの位置の都合で入る空白を除き、語の検索をしやすくする。
        .replace(/\s+/g, '')
        // PDF から取り出した文字は、康熙部首 (例: ⼿、⾏) の字形になることがある。通常の漢字へ正規化する。
        .normalize('NFKC'),
    );
  }
  const pageCount = document.numPages;
  await loadingTask.destroy();
  return { pageCount, pageTexts };
}

/** 台本の Markdown を一時ルートの `src/docs/` に書き、CLI で PDF にして読み取る。 */
async function renderPdf(name: string, markdown: string): Promise<PdfPages> {
  const docsDir = path.join(tempRoot, 'src', 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, `${name}.md`), markdown);

  execFileSync(process.execPath, ['dist/index.js', `docs/${name}.md`], {
    cwd: tempRoot,
    stdio: 'pipe',
  });

  const outputDir = path.join(tempRoot, 'src', 'output');
  const pdfPath = path.join(outputDir, `${name}.pdf`);
  fs.renameSync(path.join(outputDir, 'output.pdf'), pdfPath);
  return readPdf(pdfPath);
}

/** ページの文字に、表の見出し行の 4 つの文字が含まれていることを検査する。 */
function expectHeaderOnPage(pageText: string): void {
  for (const label of HEADER_LABELS) {
    expect(pageText).toContain(label);
  }
}

describe.skipIf(shouldSkip)('PDF の生成 (Chrome が必要)', () => {
  beforeAll(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-script-pdf-'));

    // 本物のソースを、一時ルートの `dist/` にコンパイルする。
    execFileSync(
      process.execPath,
      [
        path.join(REPOSITORY_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
        '-p',
        path.join(REPOSITORY_ROOT, 'tsconfig.json'),
        '--outDir',
        path.join(tempRoot, 'dist'),
        '--declaration',
        'false',
        '--declarationMap',
        'false',
        '--sourceMap',
        'false',
      ],
      { cwd: REPOSITORY_ROOT, stdio: 'pipe' },
    );

    // 実行に必要な資産は、リポジトリのものを参照する。
    fs.symlinkSync(
      path.join(REPOSITORY_ROOT, 'node_modules'),
      path.join(tempRoot, 'node_modules'),
    );
    fs.symlinkSync(
      path.join(REPOSITORY_ROOT, 'fonts'),
      path.join(tempRoot, 'fonts'),
    );
    fs.copyFileSync(
      path.join(REPOSITORY_ROOT, 'styles.css'),
      path.join(tempRoot, 'styles.css'),
    );
  });

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });
  it('短い台本が 1 ページになり、見出し行とページ番号が出ることの確認に成功。', async () => {
    const { pageCount, pageTexts } = await renderPdf(
      'short',
      ['#### 案内役', 'ようこそお越しくださいました。'].join('\n'),
    );

    expect(pageCount).toBe(1);
    expectHeaderOnPage(pageTexts[0] ?? '');
    expect(pageTexts[0]).toContain('ようこそお越しくださいました。');
    expect(pageTexts[0]).toContain('1/1');
  });

  it('`---` の 2 回連続で、次の内容が新しいページから始まり、見出し行が再表示されることの確認に成功。', async () => {
    const { pageCount, pageTexts } = await renderPdf(
      'page-break',
      [
        '#### 案内役',
        '前半の台詞。',
        '',
        '---',
        '---',
        '',
        '#### 副案内役',
        '後半の台詞。',
      ].join('\n'),
    );

    expect(pageCount).toBe(2);
    const [first = '', second = ''] = pageTexts;
    expect(first).toContain('前半の台詞。');
    expect(first).not.toContain('後半の台詞。');
    expect(second).toContain('後半の台詞。');
    expect(second).not.toContain('前半の台詞。');
    expectHeaderOnPage(first);
    expectHeaderOnPage(second);
    expect(first).toContain('1/2');
    expect(second).toContain('2/2');
  });

  it('`---` が 1 回だけなら、ページが分かれないことの確認に成功。', async () => {
    const { pageCount } = await renderPdf(
      'single-rule',
      ['#### 案内役', '前半の台詞。', '', '---', '', '後半の台詞。'].join('\n'),
    );

    expect(pageCount).toBe(1);
  });

  it('行が多くて 1 ページに収まらない台本で、どのページにも見出し行が再表示されることの確認に成功。', async () => {
    const lines: string[] = [];
    for (let index = 1; index <= 80; index++) {
      lines.push(`#### 話者${index}`, `台詞${index}。`, '');
    }

    const { pageCount, pageTexts } = await renderPdf('long', lines.join('\n'));

    expect(pageCount).toBeGreaterThanOrEqual(2);
    expect(pageTexts).toHaveLength(pageCount);
    pageTexts.forEach((pageText, index) => {
      expectHeaderOnPage(pageText);
      expect(pageText).toContain(`${index + 1}/${pageCount}`);
    });
    // 最後の行まで、PDF に書き出されている。
    expect(pageTexts.join('')).toContain('台詞80。');
  });

  it('PDF の書き出しに失敗した場合に、プロセスが終了コード 1 で終了することの確認に成功。', () => {
    const docsDir = path.join(tempRoot, 'src', 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, 'failure.md'), '#### 案内役\n台詞。\n');

    // 出力先と同じ名前のディレクトリを置き、ブラウザの起動後に書き出しを失敗させる。
    const outputPdfPath = path.join(tempRoot, 'src', 'output', 'output.pdf');
    fs.mkdirSync(outputPdfPath, { recursive: true });

    try {
      const result = spawnSync(
        process.execPath,
        ['dist/index.js', 'docs/failure.md'],
        { cwd: tempRoot, encoding: 'utf8', timeout: 60_000 },
      );

      // 時間切れで打ち切った場合は、`error` が設定される。
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      // ブラウザの起動後の失敗であることを、書き出し直前のログで確かめる。
      expect(result.stdout).toContain('PDF を書き出し中。');
      expect(result.stderr).toContain('PDF の生成に失敗しました。');
      expect(result.stderr).toContain('EISDIR');
    } finally {
      fs.rmSync(outputPdfPath, { recursive: true, force: true });
    }
  });
});
