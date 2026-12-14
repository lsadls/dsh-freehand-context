# Agent Instructions

DeepSeek Harness 插件包：把会话当作可编辑的上下文文件，需要整理时给一行提示，并注册 `fhcxt` 工具。宿主装在 `/usr/lib/node_modules/@deepseek-ai/dsh/`。

本包是独立 git 仓库（上层 `agentConfig/dsh` 已 ignore 它）。

## 命令

| Task          | Command                          |
| ------------- | -------------------------------- |
| 全部测试      | `node --test test/`              |
| 单个测试文件  | `node --test test/fhcxt.test.js` |
| 语法检查      | `node --check index.js`          |
| 格式化        | `npm run format`                 |
| 打包内容检查  | `npm run pack:check`             |
| 安装本地 hook | `npm run prepare`                |

## 提交前自动化

`.husky/pre-commit` 跑 `lint-staged`、`npm run check`、`npm test`；husky 由 `npm run prepare` 安装，`core.hooksPath` 指向本仓库的 `.husky/_`。

`.husky/_` 是 `npm run prepare` 生成的目录，被 `.gitignore` 排除：新克隆或重新 `git init` 后先跑一次 `npm run prepare`，否则 `core.hooksPath` 指向一个空目录，commit 静默跳过全部检查。

验证只走这个 hook：改完直接 `git commit`，不要再手动跑 `node --test`、`npm run check` 或 `prettier --check` —— 同一批检查跑两遍是白花时间。hook 失败时只按失败项修，不必重跑其余项。

## 仓库

- `.gitignore` 只管依赖、生成物与本地产物：`node_modules/`、`.husky/_`、`.fhcxt/`、日志、缓存与测试输出、`.tgz` 包、`.env*`、编辑器/系统噪声。
- `package-lock.json` 入库，不要 ignore 它。

## 不变量

- 工具只有 `survey`、`apply`、`recall` 三个 action，其余在 `execute` 入口直接拒绝；拼错的 action 不得落进 apply 分支。
- 折叠按块号解析，不按 token 算术。块号是位置，编辑后重排只影响新表。
- meter 行每次调用重注入，不能作折叠端点；夹在区间中间合法。
- 区间不可重叠、不可倒序；拒绝文案必须带当前表规模，重试者不能为此再花一次 survey。
- 包内不得出现本机专属路径。

## Docs Index

- CHANGELOG.md — cutting a release: Unreleased entries, Keep a Changelog + SemVer
- README.md — installing or configuring the plugin: host requirement, config keys
- docs/ — mechanisms, traps, invariants only
  - quick-start/index.md — 首次安装到可用: 前置条件与配置步骤
  - learn/index.md — 改行为前: 每个概念一个 home 文件
  - reference/index.md — 查某个导出的契约: 每个导出一条 entry

改行为 → 同步 `docs/reference/*.md` 与 `docs/learn/*.md`，并在 `CHANGELOG.md` 的 `## [Unreleased]` 追加英文条目。内部链接必须解析，相对路径按所在文件目录计算。
