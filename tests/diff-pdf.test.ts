import * as cheerio from 'cheerio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateDiffHtml } from '../ts/diff-pdf';

/** 差分 HTML の 1 行から読み取った、種類と行番号とテキスト。 */
interface ReadDiffRow {
  type: string;
  oldNumber: string;
  newNumber: string;
  text: string;
}

/** 差分 HTML の表から、行の種類と行番号とテキストを順に読み取る。 */
function readDiffRows(html: string): ReadDiffRow[] {
  const $ = cheerio.load(html);
  return $('tr.diff-line')
    .toArray()
    .map((tr) => {
      const $tr = $(tr);
      const typeClass = (tr.attribs['class'] ?? '')
        .split(/\s+/)
        .find((name) => name.startsWith('diff-line-'));
      return {
        type: (typeClass ?? '').replace('diff-line-', ''),
        oldNumber: $tr.find('td.old-num').text(),
        newNumber: $tr.find('td.new-num').text(),
        text: $tr.find('td.line-code code').text(),
      };
    });
}

/** 末尾に改行を付けずに、行を `\n` でつなぐ。 */
function joinLines(lines: string[], separator = '\n'): string {
  return lines.join(separator);
}

/** 変更前後の行番号が、チャンクの開始位置から始まる差分。 */
const basicDiffLines = [
  'diff --git a/src/docs/index.md b/src/docs/index.md',
  'index 1111111..2222222 100644',
  '--- a/src/docs/index.md',
  '+++ b/src/docs/index.md',
  '@@ -3,4 +3,5 @@',
  ' 変更のない行。',
  '-削除された行。',
  '+追加された行。',
  '+続けて追加された行。',
  ' 末尾の行。',
];

afterEach(() => {
  vi.useRealTimers();
});

describe('行の種類の判定', () => {
  it('ヘッダー、チャンク、追加、削除、通常の行に分類されることの確認に成功。', () => {
    const rows = readDiffRows(generateDiffHtml(joinLines(basicDiffLines)));

    expect(rows.map((row) => row.type)).toEqual([
      'header',
      'header',
      'header',
      'header',
      'chunk',
      'normal',
      'delete',
      'add',
      'add',
      'normal',
    ]);
  });

  it('`--- ` と `+++ ` で始まるファイル名の行が、削除や追加でなくヘッダーになることの確認に成功。', () => {
    const rows = readDiffRows(generateDiffHtml(joinLines(basicDiffLines)));

    expect(rows[2]).toMatchObject({
      type: 'header',
      oldNumber: '',
      newNumber: '',
      text: '--- a/src/docs/index.md',
    });
    expect(rows[3]).toMatchObject({
      type: 'header',
      oldNumber: '',
      newNumber: '',
      text: '+++ b/src/docs/index.md',
    });
  });

  it('行頭の記号を含む行のテキストがそのまま保持されることの確認に成功。', () => {
    const rows = readDiffRows(generateDiffHtml(joinLines(basicDiffLines)));

    expect(rows.slice(5).map((row) => row.text)).toEqual([
      ' 変更のない行。',
      '-削除された行。',
      '+追加された行。',
      '+続けて追加された行。',
      ' 末尾の行。',
    ]);
  });
});

describe('行番号の計算', () => {
  it('チャンクの開始位置から、変更前後の行番号が数えられることの確認に成功。', () => {
    const rows = readDiffRows(generateDiffHtml(joinLines(basicDiffLines)));

    expect(
      rows.slice(5).map(({ oldNumber, newNumber }) => [oldNumber, newNumber]),
    ).toEqual([
      ['3', '3'],
      ['4', ''],
      ['', '4'],
      ['', '5'],
      ['5', '6'],
    ]);
  });

  it('ヘッダーとチャンクの行に行番号が付かないことの確認に成功。', () => {
    const rows = readDiffRows(generateDiffHtml(joinLines(basicDiffLines)));

    for (const row of rows.filter(
      (item) => item.type === 'header' || item.type === 'chunk',
    )) {
      expect([row.oldNumber, row.newNumber]).toEqual(['', '']);
    }
  });

  it('複数のチャンクで、行番号がチャンクごとに数え直されることの確認に成功。', () => {
    const rows = readDiffRows(
      generateDiffHtml(
        joinLines([
          '@@ -1,2 +1,2 @@',
          '-旧一行目。',
          '+新一行目。',
          ' 二行目。',
          '@@ -20,2 +30,3 @@',
          ' 二十行目。',
          '+追加。',
          ' 二十一行目。',
        ]),
      ),
    );

    expect(
      rows.map(({ type, oldNumber, newNumber }) => [
        type,
        oldNumber,
        newNumber,
      ]),
    ).toEqual([
      ['chunk', '', ''],
      ['delete', '1', ''],
      ['add', '', '1'],
      ['normal', '2', '2'],
      ['chunk', '', ''],
      ['normal', '20', '30'],
      ['add', '', '31'],
      ['normal', '21', '32'],
    ]);
  });

  it('行数を省略したチャンク (`@@ -10 +12 @@`) の開始位置が読み取られることの確認に成功。', () => {
    const rows = readDiffRows(
      generateDiffHtml(joinLines(['@@ -10 +12 @@', '-旧。', '+新。'])),
    );

    expect(rows[1]).toMatchObject({ type: 'delete', oldNumber: '10' });
    expect(rows[2]).toMatchObject({ type: 'add', newNumber: '12' });
  });

  it('最初のチャンクより前の通常の行に、行番号が付かないことの確認に成功。', () => {
    const rows = readDiffRows(
      generateDiffHtml(
        joinLines(['コミットの説明。', '@@ -1 +1 @@', '+追加。']),
      ),
    );

    expect(rows[0]).toMatchObject({
      type: 'normal',
      oldNumber: '',
      newNumber: '',
    });
  });

  it('改行コードが CRLF の差分でも、行末に `\\r` が残らないことの確認に成功。', () => {
    const rows = readDiffRows(
      generateDiffHtml(joinLines(['@@ -1 +1 @@', '-旧。', '+新。'], '\r\n')),
    );

    expect(rows.map((row) => row.text)).toEqual([
      '@@ -1 +1 @@',
      '-旧。',
      '+新。',
    ]);
  });
});

describe('HTML のエスケープ', () => {
  it('差分の本文に含まれる HTML の特殊文字がエスケープされることの確認に成功。', () => {
    const rawLine = `+<div class="x" data-a='y'>&</div>`;
    const html = generateDiffHtml(joinLines(['@@ -1 +1 @@', rawLine]));

    expect(html).toContain(
      '+&lt;div class=&quot;x&quot; data-a=&#039;y&#039;&gt;&amp;&lt;/div&gt;',
    );
    expect(html).not.toContain(rawLine);
    // エスケープした文字列は、HTML として読み戻すと元の文字列に一致する。
    expect(readDiffRows(html)[1]?.text).toBe(rawLine);
  });

  it('タイトルがエスケープされ、`<title>` と見出しに入ることの確認に成功。', () => {
    const html = generateDiffHtml('', '<script>alert(1)</script>');
    const $ = cheerio.load(html);

    expect(html).not.toContain('<script>alert(1)</script>');
    expect($('title').text()).toBe('<script>alert(1)</script>');
    expect($('h1').text()).toBe('<script>alert(1)</script>');
  });

  it('タイトルを省略した場合に、既定のタイトルになることの確認に成功。', () => {
    const $ = cheerio.load(generateDiffHtml('+追加。'));

    expect($('title').text()).toBe('Script Changes Diff');
  });
});

describe('メタ情報', () => {
  it('メタ情報を渡さない場合に、メタ情報の欄が出力されないことの確認に成功。', () => {
    const $ = cheerio.load(generateDiffHtml('+追加。'));

    expect($('.diff-meta')).toHaveLength(0);
  });

  it('コミットメッセージとコミットの範囲が出力され、ハッシュが 7 文字に切り詰められることの確認に成功。', () => {
    const $ = cheerio.load(
      generateDiffHtml('+追加。', 'タイトル', {
        beforeSha: 'abcdef1234567890',
        afterSha: '0123456789abcdef',
        commitMessage: '台詞を直した',
      }),
    );

    const $lines = $('.diff-meta > div');
    expect($lines.eq(0).text()).toBe('Commit: 台詞を直した');
    expect($lines.eq(1).text()).toBe('Range: abcdef1 .. 0123456');
  });

  it('コミットの範囲とメッセージが未指定の場合に、既定の表記になることの確認に成功。', () => {
    const $ = cheerio.load(generateDiffHtml('+追加。', 'タイトル', {}));

    const $lines = $('.diff-meta > div');
    expect($lines.eq(0).text()).toBe('Commit: N/A');
    expect($lines.eq(1).text()).toBe('Range: prev .. HEAD');
  });

  it('コミットメッセージがエスケープされることの確認に成功。', () => {
    const html = generateDiffHtml('+追加。', 'タイトル', {
      commitMessage: '<b>強調</b>',
    });

    expect(html).toContain('&lt;b&gt;強調&lt;/b&gt;');
    expect(html).not.toContain('<b>強調</b>');
  });

  it('生成日時が日本時間で出力されることの確認に成功。', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));

    const $ = cheerio.load(generateDiffHtml('+追加。', 'タイトル', {}));

    expect($('.diff-meta > div').eq(2).text()).toBe(
      'Generated at: 2026/1/2 12:04:05',
    );
  });
});
