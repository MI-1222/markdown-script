import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendToDiscord } from '../ts/notify-discord';

type SendOptions = Parameters<typeof sendToDiscord>[0];

/** テストで使う、待ち受けのない送信先。実際には通信しない。 */
const WEBHOOK_URL = 'http://127.0.0.1:9/webhook-for-test';

/** 日本時間で `20260102_1204` になる時刻。 */
const FIXED_TIME = new Date('2026-01-02T03:04:05Z');

/** 各テストで作る一時ディレクトリ。 */
let workDir = '';

/** `fetch` の差し替え。テストごとに作り直す。 */
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-script-notify-'));
  fetchMock = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 204 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXED_TIME);
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(workDir, { recursive: true, force: true });
});

/** 3 種類の成果物を一時ディレクトリに作り、送信オプションを返す。 */
function createOptions(overrides: Partial<SendOptions> = {}): SendOptions {
  const mainPdfPath = path.join(workDir, 'output.pdf');
  const diffFilePath = path.join(workDir, 'diff.diff');
  const diffPdfPath = path.join(workDir, 'diff.pdf');
  fs.writeFileSync(mainPdfPath, '本体 PDF の内容');
  fs.writeFileSync(diffFilePath, '差分テキストの内容');
  fs.writeFileSync(diffPdfPath, '差分 PDF の内容');
  return {
    webhookUrl: WEBHOOK_URL,
    mainPdfPath,
    diffFilePath,
    diffPdfPath,
    ...overrides,
  };
}

/** `fetch` に渡された 1 回目の呼び出しから、URL と設定と送信した `FormData` を取り出す。 */
function readFetchCall(): { url: unknown; init: RequestInit; form: FormData } {
  const call = fetchMock.mock.calls[0];
  if (!call) throw new Error('fetch が呼び出されていません。');
  const init = call[1] ?? {};
  if (!(init.body instanceof FormData)) {
    throw new Error('送信した本文が FormData ではありません。');
  }
  return { url: call[0], init, form: init.body };
}

/** 送信した `payload_json` から、メッセージ本文を取り出す。 */
function readContent(form: FormData): string {
  const payload = form.get('payload_json');
  if (typeof payload !== 'string') {
    throw new Error('payload_json が文字列ではありません。');
  }
  return (JSON.parse(payload) as { content: string }).content;
}

/** 添付したファイルを、ファイル名と内容で取り出す。無い場合は `null` を返す。 */
async function readAttachment(form: FormData, key: string) {
  const file = form.get(key);
  if (file === null) return null;
  if (typeof file === 'string') {
    throw new Error(`${key} がファイルではありません。`);
  }
  return { name: file.name, content: await file.text() };
}

describe('送信先と送信方法', () => {
  it('指定した URL へ POST で送信されることの確認に成功。', async () => {
    await sendToDiscord(createOptions());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init } = readFetchCall();
    expect(url).toBe(WEBHOOK_URL);
    expect(init.method).toBe('POST');
  });

  it('Webhook の URL が空の場合に、送信せずに失敗することの確認に成功。', async () => {
    const promise = sendToDiscord(createOptions({ webhookUrl: '' }));

    expect(fetchMock).not.toHaveBeenCalled();
    await expect(promise).rejects.toThrow(
      'Webhook の URL が指定されていません。',
    );
  });

  it('ステータスが 2xx 以外の場合に、ステータスと本文を含むエラーで失敗することの確認に成功。', async () => {
    fetchMock.mockResolvedValue(new Response('不正な送信', { status: 500 }));

    await expect(sendToDiscord(createOptions())).rejects.toThrow(
      'Discord Webhook がステータス 500 で失敗しました: 不正な送信',
    );
  });

  it('失敗時のエラーに Webhook の URL が含まれないことの確認に成功。', async () => {
    fetchMock.mockResolvedValue(new Response('拒否', { status: 404 }));

    const error = await sendToDiscord(createOptions()).catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(WEBHOOK_URL);
  });

  it('通信そのものが失敗した場合に、そのエラーが伝わることの確認に成功。', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(sendToDiscord(createOptions())).rejects.toThrow(
      'fetch failed',
    );
  });
});

describe('メッセージ本文', () => {
  it('ハッシュの先頭 7 文字とコミットメッセージが本文になることの確認に成功。', async () => {
    await sendToDiscord(
      createOptions({
        commitSha: 'abcdef1234567890',
        commitMessage: '台詞を直した',
      }),
    );

    expect(readContent(readFetchCall().form)).toBe('`abcdef1` 台詞を直した');
  });

  it('コミットメッセージが無い場合に、ハッシュだけが本文になることの確認に成功。', async () => {
    await sendToDiscord(createOptions({ commitSha: 'abcdef1234567890' }));

    expect(readContent(readFetchCall().form)).toBe('`abcdef1`');
  });

  it('ハッシュが無い場合に、`HEAD` が本文に使われることの確認に成功。', async () => {
    await sendToDiscord(createOptions({ commitMessage: '台詞を直した' }));

    expect(readContent(readFetchCall().form)).toBe('`HEAD` 台詞を直した');
  });

  it('1200 文字以内の差分が、`diff` のコードブロックとして本文に載ることの確認に成功。', async () => {
    await sendToDiscord(
      createOptions({
        commitSha: 'abcdef1234567890',
        commitMessage: '台詞を直した',
        diffText: '\n-旧。\n+新。\n',
      }),
    );

    expect(readContent(readFetchCall().form)).toBe(
      '`abcdef1` 台詞を直した\n```diff\n-旧。\n+新。\n```',
    );
  });

  it.each([
    ['ちょうど 1200 文字', 1200, true],
    ['1201 文字', 1201, false],
  ])(
    '差分が %s の場合の、本文への載せ方の確認に成功。',
    async (_label, length, isIncluded) => {
      const diffText = 'あ'.repeat(length);

      await sendToDiscord(
        createOptions({ commitSha: 'abcdef1234567890', diffText }),
      );

      expect(readContent(readFetchCall().form)).toBe(
        isIncluded
          ? `\`abcdef1\`\n\`\`\`diff\n${diffText}\n\`\`\``
          : '`abcdef1`',
      );
    },
  );

  it.each([
    ['空文字列', ''],
    ['空白と改行だけ', ' \n\t\n'],
  ])(
    '差分が %s の場合に、コードブロックが載らないことの確認に成功。',
    async (_label, diffText) => {
      await sendToDiscord(
        createOptions({ commitSha: 'abcdef1234567890', diffText }),
      );

      expect(readContent(readFetchCall().form)).toBe('`abcdef1`');
    },
  );
});

describe('添付ファイル', () => {
  it('3 種類の成果物が、日時付きのファイル名で添付されることの確認に成功。', async () => {
    await sendToDiscord(createOptions());

    const { form } = readFetchCall();
    expect(await readAttachment(form, 'files[0]')).toEqual({
      name: 'script_20260102_1204.pdf',
      content: '本体 PDF の内容',
    });
    expect(await readAttachment(form, 'files[1]')).toEqual({
      name: 'diff.diff',
      content: '差分テキストの内容',
    });
    expect(await readAttachment(form, 'files[2]')).toEqual({
      name: 'diff_20260102_1204.pdf',
      content: '差分 PDF の内容',
    });
  });

  it('ファイルが存在しない場合に、そのファイルだけが省略され、警告が出ることの確認に成功。', async () => {
    const options = createOptions();
    fs.rmSync(options.diffFilePath);

    await sendToDiscord(options);

    const { form } = readFetchCall();
    expect(await readAttachment(form, 'files[0]')).not.toBeNull();
    expect(await readAttachment(form, 'files[1]')).toBeNull();
    expect(await readAttachment(form, 'files[2]')).not.toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(options.diffFilePath),
    );
  });

  it('すべてのファイルが存在しない場合でも、本文だけで送信されることの確認に成功。', async () => {
    await sendToDiscord({
      webhookUrl: WEBHOOK_URL,
      mainPdfPath: path.join(workDir, 'none-main.pdf'),
      diffFilePath: path.join(workDir, 'none.diff'),
      diffPdfPath: path.join(workDir, 'none-diff.pdf'),
      commitSha: 'abcdef1234567890',
    });

    const { form } = readFetchCall();
    expect(readContent(form)).toBe('`abcdef1`');
    expect(form.get('files[0]')).toBeNull();
    expect(form.get('files[1]')).toBeNull();
    expect(form.get('files[2]')).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(3);
  });

  it('本体の PDF の日時付きのコピーが、同じディレクトリに保存されることの確認に成功。', async () => {
    const options = createOptions();

    await sendToDiscord(options);

    const copiedPath = path.join(workDir, 'script_20260102_1204.pdf');
    expect(fs.readFileSync(copiedPath, 'utf8')).toBe('本体 PDF の内容');
    // 元のファイルは残る。
    expect(fs.existsSync(options.mainPdfPath)).toBe(true);
  });
});
