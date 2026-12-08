import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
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

/**
 * HTML を Chrome で開き、`@font-face` で指定したフォントを読み込んで、それぞれの状態を返す。
 * PDF のフォント名では、OS に同じ名前のフォントがある場合に、指定したファイルを読めたかを区別できない。
 */
async function loadFontFaces(htmlPath: string): Promise<unknown> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlPath).href, {
      waitUntil: 'networkidle0',
    });
    // テストの型定義は DOM を含まないため、式を文字列で渡す。
    return await page.evaluate(
      `Promise.all([...document.fonts].map((face) =>
        face.load().then((loaded) => loaded.status, () => 'error')))`,
    );
  } finally {
    await browser.close();
  }
}

/** HTML を Chrome で開き、各画像の元の幅を返す。読み込めなかった画像は 0 になる。 */
async function readImageWidths(htmlPath: string): Promise<unknown> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlPath).href, {
      waitUntil: 'networkidle0',
    });
    return await page.evaluate(
      `[...document.images].map((image) => image.naturalWidth)`,
    );
  } finally {
    await browser.close();
  }
}

/**
 * HTML を Chrome で開き、読み込みに成功した画像のファイル名を、名前順に返す。
 * `document.images` に含まれない画像 (CSS の `url()` など) も対象になる。
 */
async function readLoadedImageNames(htmlPath: string): Promise<string[]> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  try {
    const page = await browser.newPage();
    const names = new Set<string>();
    page.on('requestfinished', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.endsWith('.png')) {
        names.add(decodeURIComponent(path.posix.basename(pathname)));
      }
    });
    await page.goto(pathToFileURL(htmlPath).href, {
      waitUntil: 'networkidle0',
    });
    return [...names].sort();
  } finally {
    await browser.close();
  }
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

  it('置き場所のパスに URL の記号がある場合に、台本と差分の PDF で文字、画像、フォントが読み込まれることの確認に成功。', async () => {
    // `#`、`?`、`%` は URL で特別な意味を持ち、`'` は CSS の文字列を閉じる。
    const specialRoot = path.join(tempRoot, "a#b?c%41 d'e");
    const assetsDir = path.join(specialRoot, 'src', 'assets');
    const docsDir = path.join(specialRoot, 'src', 'docs');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(docsDir, { recursive: true });
    fs.cpSync(path.join(tempRoot, 'dist'), path.join(specialRoot, 'dist'), {
      recursive: true,
    });
    for (const name of ['node_modules', 'fonts']) {
      fs.symlinkSync(
        path.join(REPOSITORY_ROOT, name),
        path.join(specialRoot, name),
      );
    }
    fs.copyFileSync(
      path.join(REPOSITORY_ROOT, 'styles.css'),
      path.join(specialRoot, 'styles.css'),
    );
    fs.copyFileSync(
      path.join(REPOSITORY_ROOT, 'example', 'src', 'assets', '日本語例.png'),
      path.join(assetsDir, '日本語例.png'),
    );
    fs.writeFileSync(
      path.join(docsDir, 'index.md'),
      '![見本](assets/日本語例.png)\n\n#### 案内役\n\n台本の台詞。\n',
    );

    execFileSync(process.execPath, ['dist/index.js'], {
      cwd: specialRoot,
      stdio: 'pipe',
    });

    const scriptPdfPath = path.join(specialRoot, 'src', 'output', 'output.pdf');
    const scriptPdf = await readPdf(scriptPdfPath);
    const scriptBytes = fs.readFileSync(scriptPdfPath, 'latin1');
    expect(scriptPdf.pageTexts.join('')).toContain('台本の台詞。');
    // 読み込みに失敗した画像は、元の画像と同じ寸法では埋め込まれない。
    expect(scriptBytes).toContain('/Width 1920');
    // Regular、Medium、Bold の 3 件。
    expect(
      await loadFontFaces(
        path.join(specialRoot, 'src', 'output', 'output.html'),
      ),
    ).toEqual(['loaded', 'loaded', 'loaded']);

    // 差分の PDF は、git の履歴を作らずに、書き出しの関数を直接呼んで確かめる。
    execFileSync(
      process.execPath,
      [
        '-e',
        `const fs = require('fs');
         const path = require('path');
         const diff = require('./dist/diff-pdf.js');
         const htmlPath = path.resolve('src/output/diff.html');
         fs.writeFileSync(htmlPath, diff.generateDiffHtml('+差分の台詞。'));
         diff.exportDiffPdf(htmlPath, path.resolve('src/output/diff.pdf'));`,
      ],
      { cwd: specialRoot, stdio: 'pipe' },
    );

    const diffPdfPath = path.join(specialRoot, 'src', 'output', 'diff.pdf');
    const diffPdf = await readPdf(diffPdfPath);
    expect(diffPdf.pageTexts.join('')).toContain('差分の台詞。');
    // Regular、Bold の 2 件。
    expect(
      await loadFontFaces(path.join(specialRoot, 'src', 'output', 'diff.html')),
    ).toEqual(['loaded', 'loaded']);
  });

  it('名前に `#`、`?`、`%` を含む画像が読み込まれることの確認に成功。', async () => {
    const assetsDir = path.join(tempRoot, 'src', 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const source = path.join(
      REPOSITORY_ROOT,
      'example',
      'src',
      'assets',
      'img01.png',
    );
    for (const name of ['a#1.png', 'b?1.png', 'c%41.png']) {
      fs.copyFileSync(source, path.join(assetsDir, name));
    }

    // `%` の直後に 16 進数の 2 文字が続く名前は、`%25` と書く。
    await renderPdf(
      'image-names',
      [
        '![](assets/a#1.png)',
        '![](assets/b?1.png)',
        '![](assets/c%2541.png)',
        '<img srcset="assets/a#1.png">',
        // `src` の画像は存在しないため、読み込めれば `source` の指定が使われている。
        '<picture>\n<source srcset="assets/b?1.png">\n<img src="assets/none.png">\n</picture>',
      ].join('\n\n'),
    );

    expect(
      await readImageWidths(
        path.join(tempRoot, 'src', 'output', 'output.html'),
      ),
    ).toEqual([1920, 1920, 1920, 1920, 1920]);
  });

  it('`poster`、SVG の `image` と `feImage`、CSS の `url()` で指定した、名前に記号を含む画像が読み込まれることの確認に成功。', async () => {
    const assetsDir = path.join(tempRoot, 'src', 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const source = path.join(
      REPOSITORY_ROOT,
      'example',
      'src',
      'assets',
      'img01.png',
    );
    const names = [
      'poster#.png',
      'poster?.png',
      'svg#.png',
      'xlink#.png',
      'filter#.png',
      'attribute#.png',
      'attribute?.png',
      'element#.png',
      '全角　#.png',
    ];
    for (const name of names) {
      fs.copyFileSync(source, path.join(assetsDir, name));
    }

    await renderPdf(
      'other-image-urls',
      [
        '#### 案内役',
        '<video poster="assets/poster#.png"></video>\n<video poster="assets/poster?.png"></video>',
        '<svg><image href="assets/svg#.png" width="80" height="45"/><image xlink:href="assets/xlink#.png" width="80" height="45"/></svg>',
        '<svg><filter id="effect"><feImage href="assets/filter#.png"/></filter><rect width="80" height="45" filter="url(#effect)"/></svg>',
        '<div style="background-image: url(\'assets/attribute#.png\')">一</div>',
        '<div style="background-image: url(assets/attribute?.png)">二</div>',
        '<div style="background-image: url(assets/全角　#.png)">三</div>',
        '<style>.sample { background-image: url("assets/element#.png"); }</style>',
        '<div class="sample">四</div>',
      ].join('\n\n'),
    );

    expect(
      await readLoadedImageNames(
        path.join(tempRoot, 'src', 'output', 'output.html'),
      ),
    ).toEqual([...names].sort());
  });
});
