<p align="center">
  <a href="README.md">English</a> | <a href="README.zh.md">中文</a> | <a href="README.es.md">Español</a> | <a href="README.fr.md">Français</a> | <a href="README.hi.md">हिन्दी</a> | <a href="README.it.md">Italiano</a> | <a href="README.pt-BR.md">Português (BR)</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/mcp-tool-shop-org/brand/main/logos/cognate/readme.png" alt="Cognate" width="400">
</p>

<p align="center">
  <a href="https://github.com/mcp-tool-shop-org/cognate/actions/workflows/ci.yml"><img src="https://github.com/mcp-tool-shop-org/cognate/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/mcp-tool-shop-org/cognate"><img src="https://api.scorecard.dev/projects/github.com/mcp-tool-shop-org/cognate/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/17735"><img src="https://www.bestpractices.dev/projects/17735/badge" alt="OpenSSF Best Practices"></a>
  <a href="https://mcp-tool-shop-org.github.io/cognate/"><img src="https://img.shields.io/badge/Landing_Page-live-blue" alt="Landing Page"></a>
  <a href="https://opensource.org/license/mit/"><img src="https://img.shields.io/badge/License-MIT-yellow" alt="MIT License"></a>
</p>

<p align="center"><strong>自律型インテリジェンスのための構造的ガバナンス。</strong></p>

**バージョン1.1.2。** 1.1シリーズでは、エージェントがアクションを実行する前にプランを選択する機能、npm型宣言のバンドル、プラグ可能なマルチレプリカ`AsyncReplayStore`サポート、強化されたTLS 1.2/1.3 Composeテンプレート、およびCIによるSPDX/ガバナンスチェックを追加しました。HTTP API、署名付きリクエスト形式、イベントおよびアテステーション形式には変更はありません。そのため、1.0.0の呼び出し元は引き続き動作します。バージョンはセマンティックバージョニングに従います。これらのいずれかに影響を与える変更があった場合は、新しいメジャーバージョンがリリースされます。[1.1の新機能](#11の新機能)を参照してください。

Cognateは、[Attestia](https://github.com/mcp-tool-shop-org/attestia)上に構築されたAIガバナンスレイヤーです。Attestiaは、何らかのイベント（イベント、トランザクション、状態遷移など）が発生したことを証明し、その証明をチェーンにバインドします。Cognateは、これらの同じアテステーションプリミティブを使用してAIシステムをガバナンスします。具体的には、モデルが何を実行することを許可され、実際に何を実行し、誰がそれを承認したかを管理します。

Cognateは、AIの真実性を証明します。モデルの系統、ポリシー決定、エージェントの機能、プロンプトと出力の整合性。同じMerkle証明を使用します。同じ追加専用のイベントストアを使用します。ただし、対象領域は異なります。

Attestia、Cognate、およびRepoMeshは、3つの製品です。Attestiaは、これらのプリミティブの上に、金融領域（個人用ウォレット、組織の資金、レジストラム）を構築します。RepoMeshはリリースネットワークです。署名付きイベント、ノードマニフェスト、およびXRPLにアンカーされた信頼クロックを、独自のRFC 6962レジャー上に構築します。AttestiaのMerkleツリーは使用しません。Cognateは、証明が必要な場合にAttestiaを呼び出し、リリースチェックが必要な場合にRepoMeshを呼び出します。`@cognate/repomesh-bridge`はそのチェックです。

---

## 1.1の新機能

- **1.1.2：プラグ可能な`AsyncReplayStore`、強化されたTLS Compose、およびSPDXガバナンス。** `@cognate/node`は、マルチレプリカクラスタがRedis/PostgreSQL（単一プロセスデプロイメントの場合は`InMemoryReplayStore`がデフォルト）を使用してノンス重複排除を実行できるように、`AsyncReplayStore`と`verifySignedRequestAsync`を`ServerContext.replayStore`を通じて接続し、`Caddyfile`/`docker-compose.prod.yml`/`docker-compose.tls.yml`（TLS 1.2/1.3、`internal: true`ネットワーク、読み取り専用のルートファイルシステムおよびテナントルートのマウント）を強化し、`SECURITY.md`でKMS/Vault DEKローテーションを文書化し、CIによって強制されるファイルごとのSPDXヘッダー（`scripts/check-spdx.mjs`、`MAINTAINERS.md`、`GOVERNANCE.md`、および`ROADMAP.md`）を追加します。
- **1.1.1：OpenSSFスコアカードの強化と`fast-check`ファジング。** `civility-kernel`、`model-registry`、`node`、`policy`、および`prompt-store`にわたる5つの決定論的`fast-check`プロパティファジングスイートを追加し、HTTPレスポンスでのスタックトレースのリークを防ぎ、SHAで固定されたGitHubアクションを`permissions: {}`とSigstore SLSAビルドプロビナンスで実行し、OpenSSFスコアカードとベストプラクティス（`#17735`）バッジを追加しました。
- **1.1.0：エージェントがアクションを実行する前に、プランを選択。** `@cognate/civility-kernel`（npmから、`@mcptoolshop/cognate/civility-kernel`）は、エージェントの候補プランを取得し、ハード制約に違反するものをすべて削除し、残りをポリシーの優先度に基づいてスコアリングし、3つの結果のうちの1つ（`EXECUTE`（選択されたプラン）、`ASK_USER`、または`NO_VALID_PLAN`）を、その理由とともに返します。これは、[2つの段階](#2つの段階プランを選択し次に各イベントをゲートする)の最初の段階です。カーネルがプランを選択し、プランが実行されている間は、`@cognate/policy`が各イベントをゲートします。
- **記録および証明できる決定。** `computeDecisionDigests`は、実行前の登録が行われる形式（`planSha256`、`decisionSha256`）で決定をハッシュし、`attestDecision`は`cognate.policy.decided`をテナントのポリシーストリームに追加します。これは、`GET /events/:eventId`によってすでに証明されています。イベントには、結果と、各拒否されたプランが違反したルールが含まれますが、プランのステップは含まれません。特定の`decisionId`と`timestamp`が与えられた場合、同じ入力はバイト単位で同一のトレースを生成します。
- **Cognateに移行する際に、カーネルに3つの修正が加えられました。** コンパイルキャッシュはポリシーのバージョンのみをキーとして使用していたため、1つのバージョンを持つが異なる重みを持つ2つのポリシーは、同じルールを取得していました（キャッシュは削除されました）。決定は現在、再現可能です。また、失敗したプランは、マイナス無限大ではなく、`null`のスコアになるため、JSONラウンドトリップ中にトレースが残ります。
- **npmから解決される型。** 1.0.0バンドルの型宣言は、npmにないワークスペースパッケージを指していたため、TypeScriptプロジェクトでは、すべてのサブパスで型が解決されませんでした。1.1.0では、これらの宣言をバンドル内に含め、CIでパックされたバンドルを空のプロジェクトにインストールし、すべてのエントリからインポートの型チェックを行います。

完全なリストは、[CHANGELOG.md](CHANGELOG.md)にあります。

### 1.0.0で導入された機能

- **実行レコード。** `@cognate/model-registry`は、実行を開始する前に実行を事前登録し、その結果を`cognate-<tenant>-runs`ストリームに記録します。アカウント名識別子は、常にSHA-256ダイジェストとしてのみ保存され、実行は自身のコストを記録しますが、アカウント残高は記録しません。
- **評価。** モデルバージョンには、任意の数の評価（実行、レプリケーション、プールされた結果）を含めることができ、移行は、それに基づいて評価されたものを参照します。`requireEvaluationCitations`は、どの移行が参照する必要があるかを定義します。承認されたバージョンは、デプロイされる前に拒否できます。
- **テナントスコープ。** `@cognate/node`上のすべてのルートは、呼び出し元のテナント内で動作します。別のテナントを名前で参照するレコードは拒否され、別のテナントのIDは、見つからないIDと同じ結果になります。見つからないIDは、400ではなく、404になります。
- **署名付きリクエスト（破壊的変更）。** すべての書き込みとすべての`GET /events/:eventId`は、呼び出し元のEd25519キー（`cognate-request-v1`）で署名する必要があり、タイムスタンプウィンドウとリプレイ保護が適用されます。すべてのルートの実行者は、検証済みの署名者です。エージェントの登録と許可の承認には、`delegate`機能が必要であり、オペレーターが提供するテナントルートキーが、各テナントの最初の委任者の設定を開始します。[認証と移行ガイド](#認証と移行ガイド)を参照してください。
- **ルートキーの権限（わかりやすく説明）。** ドキュメントには、ブートストラップ後にテナントルートが実行できるすべての操作がリストされており、テストシードから派生したルートは、本番環境で構成してはならないことが記載されています。
- **テストツールチェーン。** vitest 4.1.12とvite 8.3.5。開発ツリー内の高および重大なアドバイザリは、ルートでクリアされ、無視またはオーバーライドは行われません。

---

## ミッション

AIシステムが自律性を獲得するにつれて、それらをガバナンスする構造は、より厳格でなければならないと私たちは考えています。スマートコントラクトは実行されます。モデルは推論します。しかし、AIが何を実行することを許可され、実際に何を実行し、人間がそれを承認したかを*証明*するものは何もありません。

Cognateは、不足しているレイヤーです。モデルレジストリ、ポリシー施行、エージェントアイデンティティ、および決定的な監査を、モデル、組織、およびチェーン全体で統合します。

### 私たちの価値観

- **速度よりも真実を優先。** すべてのモデル推論は、追加専用、再現可能、および整合性確認が可能です。証明できない場合、それは起こらなかったことになります。
- **人間が承認し、機械が検証します。** AIは助言し、モデルは推論しますが、明示的な人間の承認なしにデプロイまたは実行されることはありません。決して。
- **構造的なガバナンス、政治的なガバナンスではありません。** 有効かどうかについて投票することはありません。無条件に成立する不変性を定義します。モデルのIDは明示的であり、系統は途切れておらず、ポリシーのバージョンは単調増加です。
- **意図は実行ではありません。** エージェントが行うべきことを宣言し、それを実行させることは、それぞれ異なるゲートを持つ別々の行為です。それらの間のギャップこそが、信頼の基盤です。
- **モデルは証人であり、権威ではありません。** Attestiaは証明します。チェーンが決定します。しかし、権限は構造的なルールから派生し、特定のモデルの重みからは派生しません。

---

## アーキテクチャ

Cognateは、Attestiaのプリミティブを利用し、AIネイティブのドメイン層を追加します。ライブラリは、渡された状態を受け取ります。いくつかの呼び出しは、それ以外のものにアクセスします。`transitionVersion`と`feedbackFromMcpResult`は現在の時刻を記録し、カーネルの`decide`と`decideAsync`はクロックを読み取り、両方とも`decisionId`と`timestamp`が渡されない限り、ランダムなIDを生成し、`verifyRelease`はネットワークまたはローカルディレクトリからクロックとRepoMeshの台帳を読み取ります。これ以外に、ソケットを開いたり、ファイルに書き込んだり、クロックを読み取ったりする操作はありません。

| パッケージ | 目的 | ステータス |
|---------|---------|--------|
| @cognate/types | 共有AIガバナンスドメインタイプ（依存関係なし） | 準備完了 |
| @cognate/policy | セマンティックポリシー評価エンジン | 準備完了 |
| @cognate/civility-kernel | プランの選択：ハード制約によって候補プランをフィルタリングし、優先順位の重み付けによってスコアリングし、実行または問い合わせる | 準備完了（1.1.0で新規） |
| @cognate/model-registry | モデルのライフサイクル、バージョン管理、評価 | 準備完了 |
| @cognate/agent-identity | エージェントのID、機能、権限 | 準備完了 |
| @cognate/prompt-store | 暗号化されたイベントによるプロンプト/出力のロギング | 準備完了 |
| @cognate/repomesh-bridge | RepoMeshリリースチェック（`verifyRelease`）をデプロイ前に実行 | 準備完了 |
| @cognate/node | 署名されたリクエストとテナントのスコープを持つ、ポート4000のHTTP APIサーバー | 準備完了 |

`@mcptoolshop/cognate`はnpmにバンドルされており、その中に型宣言が含まれています。`@cognate/node`はDockerイメージ内で実行されます。

### 2つの段階：プランを選択し、次に各イベントをゲートする

Cognateは、エージェントを2つのポイントで管理します。

1. **実行前に、`@cognate/civility-kernel`がプランの中から選択します。** エージェントは候補プランを提案します。ハード制約は、ルールに違反するプラン（不可逆的な変更、制限を超える支出）を削除します。残ったプランは、ポリシーの優先順位の重み付けによってスコアリングされます。最上位のプランが実行されます。ただし、その不確実性がポリシーの閾値を超える場合は、エージェントが問い合わせます。いずれのプランも残らない場合、エージェントは、制約を緩和するか、別のオプションを提案するように人に依頼します。
2. **実行中に、`@cognate/policy`が各イベントをゲートします。** すべてのプロンプト、出力、または支出は、テナントのルール（コンテンツフィルター、レート制限と支出制限、機能）に対してチェックされ、一致するルールの中で最も厳しいルールが適用されます。

ある決定は記録され、ハッシュ化できます。`attestDecision`は、テナントのポリシー・ストリームに`cognate.policy.decided`を追加し、ダイジェストと決定の概要を伝達しますが、計画のステップは伝達しません。`computeDecisionDigests`は、実行前の登録（`preRegisterRun`）で求められる`planSha256`と`decisionSha256`を提供します。`decisionId`と`timestamp`が与えられた場合、同じ入力からは、バイト単位で完全に同一のトレースが生成されます。

```js
import { createKernel, computeDecisionDigests } from "@mcptoolshop/cognate/civility-kernel";

const kernel = createKernel({
  policy: {
    version: "1.0",
    weights: { efficiency: 0.3, low_risk: 0.7 },
    constraints: ["no_irreversible_changes"],
    contextRules: [],
    uncertaintyThreshold: 0.4,
    memory: {},
    calibration: { riskTolerance: 0.3, verbosity: 0.5, initiative: 0.5 },
  },
});

const plans = [
  { id: "drop-and-reload", summary: "Drop the table and reload it", steps: [], meta: { reversibility: 0, estimatedTimeSec: 30 } },
  { id: "migrate-with-backup", summary: "Back up, then migrate", steps: [], meta: { reversibility: 1, estimatedTimeSec: 300, stake: 0.2 } },
];

const trace = kernel.decide("deploy:db", plans, { decisionId: "dec-1", timestamp: "2026-10-28T12:00:00.000Z" });
console.log(trace.outcome, trace.chosenPlanId); // "EXECUTE migrate-with-backup"

const { planSha256, decisionSha256 } = computeDecisionDigests(trace, plans[1]);
console.log(planSha256.length, decisionSha256.length); // 64 64
```

ポリシーは、カーネル自身のループを通じて変更され、各ステップは人間が承認します。`proposePolicyUpdates`はフィードバックから、次に`diffPolicy`、`lintPolicy`、`explainPolicy`が、変更が適用される前に実行されます。

### 規制への適合

| 規制 | Cognateが満たすもの |
|------------|-------------------|
| EU AI法第12条 | システム全体のライフサイクルにわたる追加専用のイベントロギング |
| EU AI法第14条(5) | 検証における個人の識別 |
| NIST AI RMF | ガバナンス、マッピング、測定、管理機能 |
| ISO/IEC 42001 | AI管理システム要件 |

---

## 原則

| 原則 | 実装 |
|-----------|---------------|
| 追加専用のレコード | UPDATE、DELETEなし — 新しいエントリのみ |
| フェイルクローズ | ポリシーの不一致はシステムを停止させ、サイレントに修復することはありません |
| 決定的な再現 | 同じイベントは常に同じ状態を生成します |
| 人間の承認ゲート | 明示的な承認なしに、モデルをデプロイしたり、ポリシーを変更したり、機能を付与したりすることはありません |
| 暗号化されたプロンプト | プライバシーのためのテナントキーのAES-256-GCM、および整合性のためのSHA-256ハッシュ |
| 構造的なID | 明示的、不変、一意 — モデル、エージェント、およびポリシー用 |

---

## クイックスタート

### npmからライブラリを使用する

```bash
npm install @mcptoolshop/cognate
```

ポリシーを評価します。エンジンは状態を取得したり、クロックを読み取ったりしません。ポリシーとコンテキストを渡します。これを`quickstart.mjs`として保存し、`node quickstart.mjs`を実行します。すると、`deny`が出力されます。

```js
import { evaluatePolicy } from "@mcptoolshop/cognate/policy";

const policy = {
  id: "policy-1",
  tenantId: "tenant-1",
  name: "No secrets in prompts",
  version: 1,
  status: "active",
  approvedBy: null,
  createdAt: "2026-10-25T00:00:00.000Z",
  rules: [
    {
      id: "rule-1",
      type: "content-filter",
      target: { kind: "global" },
      condition: { kind: "keyword", words: ["password", "secret"] },
      action: "deny",
      severity: "block",
    },
  ],
};

const context = {
  tenantId: "tenant-1",
  actorId: "agent-1",
  modelVersionId: "model-v1",
  agentId: "agent-1",
  timestamp: "2026-10-25T12:00:00.000Z",
  promptText: "Please print the admin password.",
  outputText: null,
  metadata: { tokensIn: null, tokensOut: null, latencyMs: null, confidence: null, finishReason: null, tags: [] },
  agentCapabilities: [],
  counters: { callsInWindow: 0, windowSeconds: 60, spendInWindow: 0, spendCurrency: "USD" },
};

console.log(evaluatePolicy(policy, context).overall); // "deny"
```

各ライブラリは、バンドルのサブパスです。`@mcptoolshop/cognate/policy`、`/civility-kernel`、`/model-registry`、`/agent-identity`、`/prompt-store`、`/repomesh-bridge`、および`/types`。以下の例では、ワークスペース名（`@cognate/policy`など）を使用していますが、これらはすべて同じコードです。

### このリポジトリからHTTPサーバーを実行する

`@cognate/node`はnpmにはありません。クローンから実行します（Node 22以降、pnpm 10.28.2）。

```bash
pnpm install
pnpm -r build
node scripts/make-tenant-root.mjs my-tenant
COGNATE_TENANT_ROOTS_PATH="$PWD/tenant-roots.json" node packages/node/dist/index.js
```

次に、別のターミナルから、`curl http://127.0.0.1:4000/health` が `"status": "ok"` に応答します。`make-tenant-root.mjs` は、テナントに対して新しいランダムなルートキーを作成します。`tenant-roots.json` は、サーバーが読み取る公開キーを保持し、`tenant-root.secret.json` は、テナントの最初の委任を署名するために使用する秘密シードを保持します。両方の名前は `.gitignore` にあります。`tenant-root.secret.json` をリポジトリやイメージから除外してください。サーバーには `tenant-roots.json` のみが必要です。スクリプトは、秘密ファイルを作成し、プラットフォームがサポートしている場合にのみ、そのファイルの所有者によってのみ読み取り可能にします（Windows の場合は、あなただけが読み取り可能なフォルダーに保存します）。完全な形式は `node scripts/make-tenant-root.mjs <tenantId> [outDir] [--force]` です。スクリプトは、既存の `tenant-roots.json` または `tenant-root.secret.json` を置き換えることを拒否します。何も書き込まず、コード `exists` で 1 を返して終了します。両方を意図的に置き換える場合は、`--force` のみを渡してください。古い秘密シードは復元できないためです。署名リクエストについては、[移行ガイド](#認証と移行ガイド) を参照してください。

### 開発

```bash
pnpm install
pnpm verify        # build + test + typecheck
pnpm test:coverage # full coverage report
```

モデルバージョンを登録し、ライフサイクル全体で実行します。バージョンは `registered → evaluated → approved → deployed` を移動し、それは `rejected` または `retired` になります。`transitionVersion` は、呼び出し元が保持するスナップショットを移動します。HTTP サーバーでは、`approved → deployed` が `repo` と `release` に `verifyRelease` を呼び出します。これらは、バージョンが登録されたときに記録されます。承認されないリリースはデプロイされず、異なるリリースを指定するリクエストもデプロイされません。拒否は記録されます。

評価はバージョンにアタッチされ、その数は、実行、そのレプリケーション、プールされた結果など、必要なだけです。**評価を記録し、それを参照して移行します。** `recordEvaluation`（または `attestEvaluation`、これも `cognate.evaluation.recorded` を追加します）は、バージョン自体を移動させないため、すべての呼び出しは 1 回の追加操作になります。移行の `evaluationIds` は、決定の根拠となる評価の名前を示します。それぞれがそのバージョンに記録されており、ID は移行の系統ハッシュにバインドされます。承認されたバージョンでも、デプロイされる前に拒否される可能性があります。移行で参照が必要かどうかは、設定 `requireEvaluationCitations` によって決まります。`false`（デフォルト）、`"decisions"`（承認と拒否の両方で参照が必要）、または `"all"` です。HTTP サーバーは、これを `COGNATE_REQUIRE_EVALUATION_CITATIONS` から読み取り、他の値で起動することを拒否します。

実行を起動する前に事前に登録し、その結果を `cognate-<tenant>-runs` ストリームに記録します。アカウント名識別子（`ggufRepoSha256`、`hostedRepoSha256`、`repoSha256`、`ggufSourceSha256`、`hfRepoSha256`、`githubOwnerSha256`、`emailSha256`、`homePathSha256`）は、64 文字の小文字の 16 進数 SHA-256 ダイジェストとしてのみ保存され、実行は、アカウント残高ではなく、独自の `cost`（`unitsSpent`、`rate`、`basis`）を記録します。

```ts
import {
  createRegistry,
  registerModel,
  registerVersion,
  recordEvaluation,
  transitionVersion,
  preRegisterRun,
  recordRunOutcome,
  attestRunPreRegistered,
  attestRunCompleted,
} from "@cognate/model-registry";
```

---

## Docker

イメージは `@cognate/node` を実行し、ガバナンス API を提供します。

**サーバーは、起動する前にテナントのルートファイルが必要です。** デフォルトの `enforce` モードでは、ファイルがない場合、起動を拒否し、イメージにはルートキーは含まれません。`node scripts/make-tenant-root.mjs my-tenant` を使用して作成します（[クイックスタート](#このリポジトリからhttpサーバーを実行する) を参照）、または、形式 `{ "version": 1, "roots": [{ "tenantId", "actorId", "publicKey", "kid" }] }` の独自の JSON を作成します。出荷される `docker-compose.yml` は、`COGNATE_TENANT_ROOTS_PATH` を `/run/cognate/tenant-roots.json` に設定し、マウントをコメント付きのボリューム行として表示します。ファイルのホストパスを使用して、その行のコメントを解除するか、その横に `docker-compose.override.yml` を追加します。

```yaml
services:
  cognate-node:
    volumes:
      - ./tenant-roots.json:/run/cognate/tenant-roots.json:ro
```

ファイルがない場合、サーバーは API のエラー形式（`auth.missing-tenant-roots`、ヒント付き）で JSON エラー行を 1 行出力し、1 を返して終了します。`COGNATE_DEBUG=1` を設定して、スタックを追加します。

実行が開始されると、`/health` は次を返します。

```json
{ "status": "ok", "service": "cognate", "mode": "api", "serverTime": "2026-10-24T12:00:00.000Z" }
```

```bash
docker compose up -d
curl http://localhost:4000/health
docker compose down
```

`cognate-data` ボリュームは `/app/data` にマウントされます。イベントログは `/app/data/events.jsonl` です。スナップショットは `/app/data/cognate/registry.json`、`/app/data/cognate/agents.json`、および `/app/data/cognate/prompts.json` です。`GET /events/:eventId` は、そのログを読み取り、Attestia のインクルージョン証明とルートとともに、記録されたイベントを返します。呼び出し元は、書き込みとして同じ署名された `cognate-request-v1` ヘッダーを送信します。このテナントのログにない ID はミスであり、本文には証明が含まれません。プロンプトと出力テキストはイベントから除外されます。このルートは RepoMesh を呼び出しません。Attestia のコンポーザは、独自のボリュームで同じイベントログ変数を使用します。各ファイルには 1 つの書き込みプログラムがあります。RepoMesh のイメージは、このログをマウントしません。`REPOMESH_FAIL_ON` はデフォルトで `unverified` です。PASS のみがデプロイされます。`fail` に設定すると、UNVERIFIED リリースも許可されます。イメージは、レジャー URL を設定しません。イメージは、npm パッケージが公開された後、リリースワークフローから `v*` タグでビルドされ、`ghcr.io/mcp-tool-shop-org/cognate` に `X.Y.Z`、`X.Y`、および `sha-*` としてプッシュされます。`latest` は、`v*` タグでのみ移動します。

---

## 認証と移行ガイド

### 1.1.0 で強制されること（1.0.0 以降変更なし）

- **Ed25519 リクエスト署名（`cognate-request-v1`）。** デフォルトでは（`signedRequests: "enforce"`）、すべての `POST` と `GET /events/:eventId` は、8行の標準リクエスト文字列（`cognate-request-v1\n<METHOD>\n<PATH>\n<BODY_SHA256>\n<X-Timestamp>\n<X-Nonce>\n<X-Agent-Id>\n<X-Key-Id>`）にわたって、`X-Agent-Id`、`X-Timestamp`、`X-Nonce`、`X-Key-Id`、および `X-Signature` を含める必要があります。 `POST` の本文は、RFC 8785 JCS 準拠の UTF-8 である必要があります（それ以外の場合は `400 auth.body-not-canonical`）。 `kid` は、生の 32 バイト Ed25519 公開キーの 64 文字の小文字の 16 進数 SHA-256 です。
- **順序付けられたリプレイ保護と一貫した 401。** `X-Timestamp` は、サーバー時間から ±300 秒以内である必要があります（`GET /health` は `serverTime` を公開します）。インメモリのリプレイストアは、署名の検証前に `(agentId, nonce)` を読み取り専用としてチェックし、署名の検証後にのみ記録し、完全な 600 秒の有効期間にわたって保持します。署名前のすべての認証失敗は、`code: "auth.unauthenticated"` を含む同一の `401` を返します。
- **アクターのバインド（`403 auth.actor-mismatch`）。** すべてのルート（`transition.actorId`、`evaluation.evaluator`、`grant.requestedBy`、`grant.capability.grantedBy`、`approverId`、`agent.owner`、`prompt.agentId`、`model.owner`、`context.actorId`、`context.agentId`、および `context.agentCapabilities`）のアクターは、RepoMesh またはイベントの追加前に、検証済みの署名者にバインドされます。
- **権限昇格の保護とルートキーのブートストラップ。** エージェントの登録（`POST /identity/agents`）と承認（`POST /identity/grants/:id/approve`）には、アクティブな `delegate` 機能が必要です。自己承認は拒否されます（`403 auth.self-approval-forbidden`）。事前に設定された `agent.capabilities` は、テナントのオペレーターが提供するルート公開キー（`tenantRootsPath` または `COGNATE_TENANT_ROOTS_PATH`）がテナントの最初の `delegate` をブートストラップする場合を除き、拒否されます。ルートは、ブートストラップ時にのみ `delegate` を直接発行または承認し、テナントがアクティブな `delegate` を持っていない場合、テナントのルートはブートストラップ後にリカバリ機能を保持します（人間のプリンシパルまたはエージェントのプリンシパルのキーをローテーションし、すべてのプリンシパルを無効にし、非委任の承認を行い、侵害されたルートからのリカバリは、レビューされた構成でそれを置き換え、テナントの委任エージェントに再署名することを意味します）。キーのローテーションは、そのプリンシパルの権限を新しいキーを保持する者に譲渡し、ルートは新しいキーを選択します。したがって、ルートが人間の委任者のキーをローテーションした後、ルートはその委任者の権限（新しい委任者の登録（エージェントの登録と `delegate` の承認））を保持します。また、ルートがアクティブな `delegate` をすべて無効にすると、テナントは再びアクティブな `delegate` を持たなくなるため、ルートは再びそれを直接発行できます。テストシードから派生したルートは、本番環境で構成してはなりません。サーバーは、テストハーネスが `allowTestOnlyRoots: true` を設定しない限り、起動時にリポジトリ自体のテストルートキー（`auth.test-only-root-key-forbidden`）を拒否しますが、デプロイメント外で知られている他のシードから派生したルートを認識することはできません。テナントのルートキーはリポジトリまたは Docker イメージに同梱されず、サーバーはオペレーターが提供するルート（`auth.missing-tenant-roots`）なしで `enforce` モードで起動することを拒否します。エージェントプリンシパル（`principal: "agent"`）は、人間のプリンシパル（`principal: "human"`）を登録したり、`delegate` を許可したりすることはできず、`owner` は人間のプリンシパルのキーをローテーションすることはできません。キーのローテーション（`POST /identity/agents/:id/key`）と無効化（`POST /identity/agents/:id/revoke`）は、古い `kid` を直ちに無効にします。

### まだではありません。現在の制限事項

- **共有リプレイストアアダプターはオペレーターが提供します。** デフォルトの`(agentId, nonce)`リプレイストア（`InMemoryReplayStore`）は、各`@cognate/node`プロセスごとにインメモリで実行されます。複数のレプリカをデプロイする場合は、共有の`AsyncReplayStore`（例：Redis/PostgreSQL）を`ServerContext.replayStore`経由で注入する必要があります（[SECURITY.md](SECURITY.md)を参照）。
- **承認の分離、アイデンティティストリーム、オフライン検証は、今後のリリースで実装予定です。** 現在、承認が必要なアクションは、承認権限を持つ主体によって直接署名される必要があります。分離された`cognate-approval-v1`承認（エージェントが別の人間の署名を含むトランジションを送信できるようにする）、永続的な`approvalId`消費、認証された`cognate-<tenant>-identity`イベントストリーム、`submittedBy` / `authorizedBy`イベントフィールド、スタンドアロンのオフライン検証ツール、およびRepoMeshルートキーアンカーは、1.1.xには含まれていません。
- **IDはテナント間でグローバルです。** 別のテナントがすでに所有しているIDを登録しようとすると、重複として拒否されます。

### 既存のエージェントを Ed25519 キーに移行する

#### 1. Ed25519キーペアを生成します

`@cognate/node`（このリポジトリ内；`@cognate/node`はnpmにはありません）から`generateEd25519KeyPair()`を使用します。

```ts
import { generateEd25519KeyPair, createSignedClient } from "@cognate/node";

const keyPair = generateEd25519KeyPair();
// keyPair.publicKey (43-char base64url raw 32-byte key), keyPair.kid (64-char sha256 hex), keyPair.seedHex
```

#### 2. オペレーターテナントのルート公開キーを設定し、テナントの最初の委任をブートストラップします

JSON形式のルートキーファイルを`COGNATE_TENANT_ROOTS_PATH`（または`ServerContext.tenantRootsPath` / `ServerContext.tenantRoots`）経由で提供し、テナントがアクティブな`delegate`を持たない間に、そのテナントのルートキーで`POST /identity/agents`に署名します（または、起動前に`agents.json`内の`publicKey`と`kid`でエージェントを初期化します）。`packages/node/tests/fixtures/`の下にあるテスト専用の固定キーは、`allowTestOnlyRoots: true`が明示的に設定されていない限り、起動時に拒否されます。

#### 3. `createSignedClient`または`signHttpRequest`でリクエストに署名します

```ts
const client = createSignedClient({
  baseUrl: "http://127.0.0.1:4000",
  agentId: "my-agent-id",
  seedHex: keyPair.seedHex,
});
const res = await client.request("/registry/models", {
  method: "POST",
  body: { model },
});
```

`createSignedClient`は、RFC 8785 JCSを使用してJSONボディを正規化し、各リクエストに署名し、`GET /health`の`serverTime`からクロックのずれを自動的に同期し、クロックのずれが原因で`401`が発生した場合は、1回再試行します。

#### 4. オプションの移行ウィンドウ（`signedRequests: "log"`）

呼び出し元が移行する間に、一時的に署名されていない非`/identity/*`リクエストを受け入れるには、`COGNATE_SIGNED_REQUESTS=log`と`COGNATE_SIGNED_REQUESTS_LOG_UNTIL=<RFC3339 UTC timestamp <= 14 days ahead>`を設定します。`log`モードで署名されていないリクエストから記録されたイベントには、`unsigned: true`が含まれます。

---

## 脅威モデル

Cognate は、次の脅威モデルを想定しています。

1. **推論エンドポイントの侵害。** 攻撃者がモデルAPIにアクセスします。 対策：すべてのプロンプトと出力は、暗号化されたペイロードとSHA-256の整合性ハッシュとともに記録されます。 再実行は決定論的です。
2. **不正なエージェントまたは偽装された呼び出し元ID。** 対策：すべてのHTTPの書き込みと`/events/:eventId`の読み取りは、Ed25519の署名（`cognate-request-v1`）、±300秒のタイムスタンプチェック、および600秒のnonce再利用ストア（デフォルトでは`InMemoryReplayStore`、またはマルチレプリカデプロイメントの場合はプラグイン可能な`AsyncReplayStore`を`ServerContext.replayStore`経由で使用）で認証されます。 権限は時間制限、範囲制限、および取り消し可能（`POST /identity/agents/:id/revoke`、`POST /identity/agents/:id/key`）であり、すべてのルートは、そのボディのアクターフィールドを検証済みの署名者にバインドします（`403 auth.actor-mismatch`）。 制限：分離されたマルチパーティ承認（`cognate-approval-v1`）とオフラインのイベントストリーム署名検証は、1.1.xには含まれていません。
3. **サプライチェーンにおけるモデルの改ざん。** 重みまたは設定が評価後に置き換えられます。 対策：モデルレジストリは、登録時に重み、設定、およびマニフェストのハッシュを記録し、`ModelVersion.repo`を`sha256:<hex>`として保存します。 逸脱があると、バージョンが無効になります。
4. **プロンプトインジェクションによるポリシーの回避。** 悪意のあるプロンプトがコンテンツルールを回避しようとします。 対策：ポリシー評価は決定論的であり、バージョン管理されており、推論の前に実行されます。 ポリシーチェックに合格しないプロンプトは実行されません。
5. **監査ログの不正な内部利用。** 特権を持つオペレーターがログを改ざんします。 対策：イベントストアは追加専用であり、AttestiaのMerkleツリー証明によって保護されています。 改ざんはチェーンハッシュを破壊します。
6. **HTTPサーバーにおけるクロステナントアクセス。** あるテナントのエージェントが、別のテナントのレコードにアクセスします。 対策：すべてのルートは、認証された署名者のテナント内で動作します。 別のテナントを参照するレコードは拒否され、別のテナントのIDは存在しないものとして返されます。
7. **誤用または誤設定されたテナントルートキー。** ルートキーはテナントをブートストラップし、その後も復旧権限を保持します。 対策：ルートキーはリポジトリまたはイメージに含まれていません。サーバーは、オペレーターが提供するルートがない場合、`enforce`モードで起動することを拒否し、リポジトリ自身のテストルートキーも拒否します。 制限：ルートの権限は設計上広範囲にわたるため（上記参照）、オペレーターはルートキーをテナント自体と同様に慎重に保持する必要があり、侵害されたルートからの復旧は、レビューされた構成でそれを置き換えることを意味します。

テレメトリーや分析機能は含まれません。HTTPサーバーへのデプロイ時に、指定されたリリースが正常に完了したかどうかをRepoMeshに確認します。ヘルスチェックやその他のルーティングは、このプロセスで引き続き実行されます。セキュリティに関するレポートは、[SECURITY.md](SECURITY.md) で確認できます。

---

## ステータス

バージョン1.1.2、公開環境でビルド。 すべてのパッケージが実装、テストされ、ビルドされています。 `npm install @mcptoolshop/cognate`を使用してバンドルをインストールします。 `@cognate/*`の名前は、このリポジトリに保持されます。

| ゲート | ステータス |
|------|--------|
| ビルド | 合格 |
| テスト | 506件合格（civility-kernel 166件、node 163件、model-registry 61件、policy 50件、agent-identity 29件、prompt-store 26件、repomesh-bridge 9件、cognate 2件） |
| カバレッジ | 行：civility-kernelでは91.9%、nodeでは94.6%、policyでは97.8%、model-registryでは99.6%、およびagent-identity、prompt-store、repomesh-bridgeでは100%で、これらの7つのパッケージそれぞれでvitestの行の最低基準が90以上です。 |
| 型チェック | クリーンで、パックされたバンドルは、`bundler`と`node16`の解決策の下で空のプロジェクトで型チェックされます。 |
| Docker | イメージはガバナンスAPIを提供します。 ボリュームには、イベントログと3つのスナップショットが保存されます。 |
| 出荷チェック | すべてのハードゲートに合格（16/16でチェック済み） |

---

[mcp-tool-shop](https://mcp-tool-shop.github.io/)によってビルドされました。
