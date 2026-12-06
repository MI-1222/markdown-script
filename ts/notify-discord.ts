import fs from 'fs';
import path from 'path';

/** プロジェクトルート。`dist/` の一つ上を指す。 */
const ROOT_PATH = path.join(__dirname, '..');
const SRC_BASE_PATH = path.join(ROOT_PATH, 'src');
const OUTPUT_DIR = path.join(SRC_BASE_PATH, 'output');

/** 差分テキストを本文にプレビューとして載せる最大の文字数。これを超える場合は載せない。 */
const MAX_DIFF_PREVIEW_LENGTH = 1200;

/**
 * Discord Webhook 送信用のオプション。
 */
interface DiscordNotificationOptions {
  /** Webhook の URL。ログやエラーメッセージに含めない。 */
  webhookUrl: string;
  /** 成果物の PDF のパス。 */
  mainPdfPath: string;
  /** 差分テキストファイルのパス。 */
  diffFilePath: string;
  /** 差分整形 PDF のパス。 */
  diffPdfPath: string;
  /** コミットのハッシュ。本文には先頭 7 文字を使う。 */
  commitSha?: string | undefined;
  /** コミットメッセージ。 */
  commitMessage?: string | undefined;
  /** コミットの作者名。受け取るだけで、現在は本文に使っていない。 */
  authorName?: string | undefined;
  /** リポジトリの URL。受け取るだけで、現在は本文に使っていない。 */
  repoUrl?: string | undefined;
  /** 差分テキスト。1200 文字以内の場合だけ、本文にプレビューとして載せる。 */
  diffText?: string | undefined;
}

/**
 * 指定されたファイルを Blob に変換して FormData に追加する。
 * ファイルが存在しない場合は、警告を出力して追加しない。
 *
 * @param formData FormData インスタンス。
 * @param formKey フィールド名 (例: `files[0]`)。
 * @param filePath ファイルパス。
 * @param fileName 送信時のファイル名。
 */
function attachFileToFormData(
  formData: FormData,
  formKey: string,
  filePath: string,
  fileName: string,
): void {
  if (!fs.existsSync(filePath)) {
    console.warn(`ファイルが見つからないため、添付を省略しました: ${filePath}`);
    return;
  }
  const fileBuffer = fs.readFileSync(filePath);
  const blob = new Blob([fileBuffer]);
  formData.append(formKey, blob, fileName);
}

/**
 * 現在の日本時間 (JST) を元に、ファイル名用の日時文字列を生成する。
 *
 * @returns `YYYYMMDD_HHmm` 形式の日時文字列。
 */
function getJstTimestampString(): string {
  const formatter = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date());
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '';

  return `${year}${month}${day}_${hour}${minute}`;
}

/**
 * Discord へ送信するメッセージ本文を組み立てる。
 *
 * @param options 送信オプション。
 * @returns 組み立てられたメッセージテキスト。
 */
function buildMessageContent(options: DiscordNotificationOptions): string {
  const shortSha = options.commitSha ? options.commitSha.slice(0, 7) : 'HEAD';
  const header = options.commitMessage
    ? `\`${shortSha}\` ${options.commitMessage}`
    : `\`${shortSha}\``;

  let diffPreview = '';
  if (options.diffText && options.diffText.trim().length > 0) {
    if (options.diffText.length <= MAX_DIFF_PREVIEW_LENGTH) {
      diffPreview = `\n\`\`\`diff\n${options.diffText.trim()}\n\`\`\``;
    }
  }

  return `${header}${diffPreview}`.trim();
}

/**
 * Discord Webhook に 3 種類の成果物とメッセージを送信する。
 * Webhook の URL が空の場合と、送信に失敗した場合は、例外を投げる。
 *
 * @param options 送信オプション。
 */
export async function sendToDiscord(
  options: DiscordNotificationOptions,
): Promise<void> {
  if (!options.webhookUrl) {
    throw new Error('Webhook の URL が指定されていません。');
  }

  const formData = new FormData();
  const content = buildMessageContent(options);

  // payload_json でメッセージ本文を渡す。
  if (content) {
    formData.append('payload_json', JSON.stringify({ content }));
  }

  const timestamp = getJstTimestampString();
  const mainPdfFileName = `script_${timestamp}.pdf`;

  // ローカルの出力ディレクトリにも、日時付きの PDF のコピーを保存する。
  if (fs.existsSync(options.mainPdfPath)) {
    const datedPdfPath = path.join(
      path.dirname(options.mainPdfPath),
      mainPdfFileName,
    );
    fs.copyFileSync(options.mainPdfPath, datedPdfPath);
  }

  // 1. メインの成果物 PDF (ファイル名に日付と時刻を付与する)。
  attachFileToFormData(
    formData,
    'files[0]',
    options.mainPdfPath,
    mainPdfFileName,
  );

  // 2. 差分テキストファイル。
  attachFileToFormData(formData, 'files[1]', options.diffFilePath, 'diff.diff');

  // 3. 差分整形 PDF。
  attachFileToFormData(
    formData,
    'files[2]',
    options.diffPdfPath,
    `diff_${timestamp}.pdf`,
  );

  console.log('Discord へメッセージとファイルを送信中。');
  const response = await fetch(options.webhookUrl, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `Discord Webhook がステータス ${response.status} で失敗しました: ${errorBody}`,
    );
  }

  console.log('Discord への通知に成功。');
}

/**
 * CLI 実行用のメイン関数。
 * 環境変数 `DISCORD_WEBHOOK_URL` が未設定の場合は、例外を投げる。
 */
async function main(): Promise<void> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) {
    throw new Error('環境変数 DISCORD_WEBHOOK_URL が設定されていません。');
  }

  const mainPdfPath = path.join(OUTPUT_DIR, 'output.pdf');
  const diffFilePath = path.join(OUTPUT_DIR, 'diff.diff');
  const diffPdfPath = path.join(OUTPUT_DIR, 'diff.pdf');

  let diffText = '';
  if (fs.existsSync(diffFilePath)) {
    diffText = fs.readFileSync(diffFilePath, 'utf8');
  }

  await sendToDiscord({
    webhookUrl,
    mainPdfPath,
    diffFilePath,
    diffPdfPath,
    commitSha: process.env.COMMIT_SHA || process.env.GITHUB_SHA,
    commitMessage: process.env.COMMIT_MESSAGE,
    authorName: process.env.COMMIT_AUTHOR,
    repoUrl: process.env.REPO_URL,
    diffText,
  });
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`Discord への通知に失敗しました。${reason}`);
    process.exitCode = 1;
  });
}
