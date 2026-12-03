# AGENTS.md

このリポジトリ（TotonoeX Chrome 拡張機能）で作業するすべてのエージェント向けの共通ガイドラインです。

## プロジェクト構成
- `extension/`: 配布・読込み対象の MV3 拡張機能本体（`content.js`, `dom-signals.js`, `premium.js`, `post-tools.js`, `manifest.json`, `popup.*`, `_locales/`）
- `src/`: ポップアップ UI のソース（`npm run build` で `extension/popup.js` / `extension/popup.css` に出力）
- `tests/`: Playwright + 実 MV3 拡張機能による自動テスト（モック DOM を使用）
- `tools/dev.mjs`: 実 X で確認するための開発用 Chrome for Testing 起動スクリプト（`npm run dev`）
- `DOM-RESEARCH.md`: 実 X で観測した DOM 構造の記録

## 実 X でのデバッグ・DOM 調査手順

X 側の仕様変更に伴う不具合調査や DOM 構造の確認は、推測やモックだけで完結させず、`npm run dev` 用の Chrome for Testing と `~/.totonoex-dev-profile` を使って実 DOM を確認すること。

### 1. 開発用ブラウザへの接続（推奨：CDP）
`npm run dev` は Playwright の Chrome for Testing を以下の条件で起動する。
- プロファイル: `~/.totonoex-dev-profile`
- 拡張機能: ローカルの `extension/` を読込み済み
- リモートデバッグ: `http://127.0.0.1:9222`（環境変数 `TOTONOEX_DEV_PORT` で変更可能）

すでに `npm run dev` が起動していれば、`http://127.0.0.1:9222/json/version` に応答する。Playwright の `chromium.connectOverCDP('http://127.0.0.1:9222')` で接続して DOM 取得・動作確認を行うこと。

```js
import { chromium } from 'playwright';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = context.pages().find(p => p.url().startsWith('https://x.com')) || await context.newPage();
// DOM 調査や動作確認を行う
await browser.close(); // CDP 接続の切断のみ（ブラウザ本体は閉じない）
```

### 2. 開発用ブラウザが起動していない場合
- まず `http://127.0.0.1:9222/json/version` を確認し、起動していなければ `npm run dev`（または `chromium.executablePath()` に `--user-data-dir=~/.totonoex-dev-profile --load-extension=<abs/extension> --remote-debugging-port=9222` を渡して起動）してから CDP 接続する。
- **重要**: Playwright の `chromium.launchPersistentContext` を既定オプションのまま `~/.totonoex-dev-profile` に対して使わないこと。macOS では Playwright が `--use-mock-keychain` を付与するため、`npm run dev` で保存したログイン Cookie を復号できず未ログイン扱いになる。
- 未ログイン画面（`https://x.com/` や `/i/flow/login` 等）にリダイレクトされた場合は、エージェント側でログインや CAPTCHA 突破を試みず、ユーザーに開発用ブラウザでのログインを依頼して再開すること。

### 3. 拡張機能の反映とデバッグ
- `src/` を変更したとき: `npm run build` を実行する。
- `extension/` の content script や `manifest.json` を変更したとき: 開発用ブラウザを再起動（`pkill -f "totonoex-dev-profile"` 後に `npm run dev`）して反映する。`chrome.runtime.reload()` は Chrome for Testing の `--load-extension` 環境で拡張機能が無効状態になることがあるため使わないこと。
- DOM の詳細を調べる際、拡張機能の介入がない素の X の DOM を見たい場合は、拡張機能なしで別ポート起動するか、設定を一時的にオフにして比較する。

### 4. 実 X 調査時の禁止・注意事項
- **読み取り・表示確認のみ**: 投稿・返信・いいね・リポスト・フォロー・アカウント設定変更・課金操作・Grok 実行など、アカウント状態を変更する操作は行わないこと。
- **機密・個人情報の非保存**: 実アカウントのユーザー名、投稿本文、実 URL、Cookie、トークンをコード・テスト・ドキュメント（`DOM-RESEARCH.md` を含む）に記録しないこと。DOM 構造や公開 SVG パスなど匿名化された情報のみ記録する。
- **表示言語非依存の設計**: DOM 識別は `data-testid`・同一オリジン URL・厳密な周辺構造・`extension/dom-signals.js` の観測済み SVG に基づいて行い、特定言語の表示文言だけに依存させないこと。

## 検証コマンド
変更後は以下を実行して問題ないことを確認する。
- 構文チェック: `npm run check`
- 自動テスト: `npm test`（個別実行は `node --test tests/settings.test.mjs` など）
- ポップアップビルド: `npm run build`（`src/` 変更時）
