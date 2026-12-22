# 客户端源码结构

根目录 `client.js` 是生成产物，**不要手改**。修改入口在 `client/src/`，完成后运行：

```sh
npm run build:client        # 生成 05-dict.js 与根目录 client.js
node scripts/build-client.mjs --check   # 只校验，不写文件
```

所有源文件按文件名顺序拼接进 `entry.template.js` 的同一个 `factory` 作用域；跨文件复用通过 `00-registry.js` 的 `__clientDef` / `__clientUse` 注册表完成。构建脚本会把普通模块各自包进一个块 `{ ... }`，避免多个模块的顶层 `const` 解构重名；模块工厂闭包捕获各自块内的绑定。`00-registry.js` 与 `05-dict.js` 保留在 `factory` 顶层，供模板最后取用。每个模块只允许依赖文件名更靠前的模块。

| 文件 | 职责 | 允许依赖 |
|---|---|---|
| `00-registry.js` | `__clientDef` / `__clientUse` 模块注册表 | 无 |
| `05-dict.js` | 自动生成：`FALLBACK_ZH` / `FALLBACK_EN` 两个词典常量 | 无（由 `locale/*.json` 的 `ui` 生成） |
| `08-constants.js` | 跨模块常量（速度池最小样本兜底） | 无 |
| `10-format.js` | 格式化、跳过原因、置信区间文案等纯函数 | 无 |
| `15-api.js` | `API` 常量与 `api()` 请求封装 | 无 |
| `20-style.js` | `CSS`、`STYLE_TAG` 与 `injectStyles(ctx)` | 无 |
| `30-primitives.js` | `BenchGlyph`、`Tag`、`GradeBadge`、`ExportLink`、`TrendChart`、`ContextNote` | `format` |
| `40-panels.js` | `ComparePanel`、`rankFit`、`FitPanel`、`AnalysisNotePanel` | `api`、`format`、`primitives` |
| `50-setup.js` | `Setup`、`Options` | `format`、`primitives` |
| `60-results.js` | `TargetTable`、`ProbeRow`、`TrendTab`、`TargetDetail` | `api`、`format`、`primitives`、`constants` |
| `70-page.js` | `BenchPage`、`BundleCard` | `api`、`format`、`primitives`、`panels`、`setup`、`results`、`constants` |
| `90-apply.js` | `apply(ctx)`、顶层常量、locale 注册与面板注册 | `api`、`style`、`primitives`、`page`、`panels` |
| `entry.template.js` | 生成 `client.js` 的外壳模板（不参与模块拼接） | 无 |

词典只有 `locale/zh.json`、`locale/en.json` 一份来源：构建脚本每次都会从两份 JSON 重新生成 `05-dict.js`，`--check` 会同时校验 `05-dict.js` 与根目录 `client.js` 均与源码一致。
