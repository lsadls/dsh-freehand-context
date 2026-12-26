# dsh-freehand-context

DeepSeek Harness 插件：把会话当作可编辑的上下文文件，超预算时注入 survey 表，用 `fhcxt` 工具折叠。

## 压缩方式

这种压缩与常见的压缩方式不同之处在于它不碰什么：每一条真实的用户发言都原样保留在原位，只有相邻两条用户发言之间的 AI 内容——assistant 消息、工具调用及其结果——被替换成一段 summary。因此折叠永远不会跨过用户发言，而是绕开它分段进行，summary 以 `summary` 块的形式占据被替换区间的位置。用户发言留在原处，会话结构就保持原有的顺序，用户在几次请求之间建立起来的逻辑关系——先问了什么、后来纠正了什么、还有什么没做完——无需从散文中重建即可读出，这正是任何"整体摘要式"压缩做不到的。

```text
压缩前（10 条 surface item）                                           压缩后（4 条）
 0  system+tools+自动注入内容  ~9,000 tok                              0  system+tools+自动注入内容  ~9,000 tok
 1  user      "Add retry to the upload client"   8 tok                 1  user      "Add retry to the upload client"   8 tok
 2  assistant tool call: read lib/upload.js     5 tok                  2  summary   summary: retry in lib/upload.js:14-40, 3 attempts on 5xx;
 3  tool      result: 120 lines  ~1,200 tok                                         `node --test test/upload.test.js` passed   27 tok
 4  assistant "I'll add backoff..." + edit lib/upload.js  11 tok
 5  tool      result: ok   1 tok
 6  assistant "Done: 3 attempts on 5xx."   7 tok
 7  user      "What about timeouts?"   6 tok                           3  user      "What about timeouts?"   6 tok
 8  assistant tool call: read lib/upload.js   5 tok                    4  summary   summary: timeout 30s, not retried (lib/upload.js:52)   15 tok
 9  tool      result: 120 lines  ~1,200 tok
10  assistant "Timeout is 30s and not retried."   9 tok

token 对比（估算；surfaceTokens 定价 = 0.28×ASCII + 1×非ASCII，不含 0 号）
surface 合计（1 号起）                  ~2,450 tok    ~56 tok
合计（含 0 号）                         ~11,450 tok   ~9,056 tok
未缓存输入（缓存按前缀匹配）            ~2,450 tok    ~48 tok

压缩后未缓存输入只有 ~48 tok：0 号与第 1 条 user 仍在缓存前缀内，从第 2 条 summary 起
才变，缓存未命中；压缩前从第 1 条起全部未命中。
```

详见 [docs/learn/why-user-turns-survive.zh.md](docs/learn/why-user-turns-survive.zh.md)。

## 安装

```bash
npm install dsh-freehand-context
```

bundle 的 `cordis.patch.yml` 会把插件条目插入 profile 根部，安装即挂载。完整步骤见 [docs/quick-start/setup.md](docs/quick-start/setup.md)。

## 配置

全部字段可选。`config` 整键替换，没写的字段回到默认值；旧键 `reminder` 仍被读取（`survey` 优先）。

| 字段                        | 默认                        | 效果                                                                                    |
| --------------------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `debug`                     | `false`                     | 记录触发判定、委派折叠与每次文件编辑                                                    |
| `file`                      | `~/.dsh/fhcxt/context.json` | 镜像路径；`~` 展开为家目录，相对路径按会话工作目录解析，`{sessionId}` 会替换            |
| `sessionScoped`             | `true`                      | 每会话独立到 `<dir>/<sessionId>/context.json`，fork 不共享镜像                          |
| `survey`                    | `true`                      | 需要整理或报告状态时注入 survey 消息；`false` 保留文件、不注入                          |
| `maxItemChars`              | `0`                         | 单个条目保留的最长文本；`0` 不截断                                                      |
| `recallMaxChars`            | `8000`                      | `recall` 回复的截断上限；`0` 不截断，调用参数 `maxChars` 可覆盖                         |
| `curateAtContext`           | `128000`                    | 上下文 token 达到此值触发；`0` 关闭                                                     |
| `curateSinceEdit`           | `0`                         | 距上次整理的增长量触发；`0` 关闭                                                        |
| `curateRepeatSteps`         | `5`                         | 无增长时，`over budget` 每隔多少步重提一次；`0` 只在增长时提                            |
| `curateAimRatio`            | `0.125`                     | 触发时的目标大小为当前 surface 的比例，上限为阈值的一半                                 |
| `curateDelegation`          | `false`                     | 由插件自己跑折叠：每次触发发一次辅助请求                                                |
| `curateDelegationProvider`  | `''`                        | 辅助请求的路由；空则关闭委派                                                            |
| `curateDelegationModel`     | `''`                        | 辅助请求的模型；空则关闭委派                                                            |
| `curateDelegationMaxTokens` | `32000`                     | 辅助请求的输出上限，推理也计入                                                          |
| `curateDelegationTimeoutMs` | `150000`                    | 辅助请求的墙钟预算，超时则不改动 survey 消息                                            |
| `curateDelegationHeader`    | `x-claude-code-agent-id`    | 辅助请求附带的请求头；留空则不附带                                                      |
| `curateDelegationAgentId`   | `freehand-curate`           | 该请求头的值                                                                            |
| `curateCommand`             | `'fhcxt-aux'`               | 手动压缩斜杠命令名（默认用 auxiliary-model，可带 `<provider>/<model>` 指定）；`''` 关闭 |
| `commandTargetTokens`       | `4000`                      | `/fhcxt-aux` 折叠希望留下的目标上下文 token 数（提示目标，非硬上限）                    |

## 特点

- **上下文即文件**：消息列表镜像为 `context.json`，模型直接编辑它来整理上下文。
- **注入即给表**：触发时注入一条 user 角色消息，内容是触发行加上当场渲染的 survey 表，不必先调 `fhcxt survey`。
- **编辑即替换**：请求发出即冻结，改文件是把改动替换进 surface，而不是改写已发出的请求。
- **按块号折叠**：区间由块号确定，不可重叠、不可倒序；`apply` 一次列出全部问题。
- **交表即上闸**：survey 表交出后只放行 `fhcxt apply`，落地或新用户消息才开闸。
- **可回读**：`recall` 取回折叠前的原文。
- **自动 retire**：survey 消息由插件自己移除，模型保留或改写都无效。
- **可选委派**：开启后由辅助模型提折叠计划，插件经同一个 `adopt()` 校验落地。

## 许可

MIT

## 社区

[LINUX DO](https://linux.do)
