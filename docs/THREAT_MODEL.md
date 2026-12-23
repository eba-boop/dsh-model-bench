# 威胁模型与数据边界（P2）

> 面向部署/维护者。插件运行时零依赖、不保存 API Key、不新开端口；本文列出主要信任边界与对应缓解。

## 1. 模型输出（不可信文本）

- **边界**：被测模型/上游返回的文本、工具参数、错误正文都按不可信数据处理。
- **缓解**：
  - 判分只做确定性规则；模型输出不参与“自评分”，不执行自然语言里的指令。
  - 落盘、CSV、Markdown、HTML 与公开读取统一经 `lib/redact.js`（Bearer / `sk-` / 邮箱 / 手机号 / 余额上下文）；`privacyMode=summary-only` 时探针原文与工具参数不落盘。
  - HTML 报告自包含、无脚本、CSP 禁脚本与外部资源；Markdown/HTML 对动态文本转义；CSV 单元格对 `= + - @` 开头做公式注入防护。
  - 探针详情与报告只展示截断后的 `why/parts/note`，不把 `probe.text` 全文写进报告。

## 2. 上游渠道错误正文（可能含账号/余额等敏感信息）

- **边界**：`result.error`、`finish.failure.message`、工具参数文本可能回显上游凭据片段或余额。
- **缓解**：`summarizeProbe` 对 `error` 做 `redactSecrets`；`store.save`、`publicRun`、导出与报告统一走 `redactRun`；`summary-only` 清空模型原文与工具参数。

## 3. 模型生成的代码（评测沙箱）

- **边界**：代码题模型输出在 `lib/sandbox.js` 执行；能力套件默认启用。
- **缓解（纵深）**：
  1. 父进程词法守卫（`FORBIDDEN` + 去注释）快速拒绝 `require/process/fetch/eval/Function/globalThis/child_process` 等危险形态，不启动 worker。
  2. `worker_threads` 独立线程：`resourceLimits`（64MB old + 16MB young + 4MB stack）、父进程墙钟超时（`max(1000ms, timeoutMs+600ms)`）后 `terminate()`；stdout/stderr 排空；worker 回传结果做形状与长度收窄（失败最多 4 条、每条 160 字符）。
  3. worker 内部 `node:vm`：null 原型上下文、`codeGeneration.{strings,wasm}=false`、`microtaskMode:'afterEvaluate'`、同步 400ms 超时；不向 vm 注入宿主对象，workerData 只传纯 JSON。
- **残余风险**：worker 线程是资源/执行隔离，不是进程级安全边界；Node/V8 的 0-day 级逃逸不在防护范围。不要在此沙箱运行敌对代码；不可信第三方代码应使用独立进程/容器/低权限账户隔离，并限制网络与文件系统。

## 4. 宿主与 HTTP 接口

- 所有 HTTP 路由挂在宿主 `webServer` 的 `/plugins/model-bench/api` 前缀，复用宿主登录会话鉴权；未登录请求由宿主返回 401；不新开端口、不匿名开放。
- 请求体仅接受 `application/json`，1 MiB 上限，响应设置 `cache-control: no-store`；报告下载设置严格 CSP。
- `/api/doctor` 只返回宿主能力探测（llm/webServer/configEditor/attachments/tools/chatTemplate 是否存在）、插件/宿主版本与启动自检时间，不返回凭据、不读取 Key。
- `/api/settings` 与 `/api/plan` 走同一鉴权；`pricing` 是用户配置的价格表，不含 API Key。

## 5. 插件代码与宿主服务

- 宿主接触点集中在 `lib/host.js`（缺失能力返回 null），新版本 DSH 服务变化时先看 `/api/doctor`。
- `lib/suites/agent.js` 的操作只在 `mkdtemp` 临时目录内（`safePath` 拒绝绝对路径与 `..`，非法字符替换），执行结束清理；不读写宿主文件。
- 插件不向外部网络发请求（除宿主 `ctx.llm.stream` 评测调用与构建期开发者手动命令）；测试全离线。
- 运行记录位于 `<DSH_HOME>/model-bench`（`DSH_MODEL_BENCH_ROOT` 可覆盖），按 `keepRuns`（默认 40）保留；可在插件页/结果页删除历史，卸载插件不会删除数据目录。
