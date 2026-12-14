# dsh-freehand-context

一个 DeepSeek Harness 插件：把模型自己的对话交给它当作**可编辑的上下文文件**，并在该整理时给一行提示。
它不提供 persona、也不提供 prompt——两者仍由挂载的 profile 决定；本包只提供那个文件、那行提示，以及改它的工具。

移植自微软研究院 [FreeHand](https://github.com/microsoft/FreeHand) 框架（arXiv:2612.02442）中上下文管理那一半，按 DSH 的 surface 模型重写。

```text
Use fhcxt | over budget: 68,400; aim: 8,550 | hint:#1-#40 (57.1k re-sent)
```

## 它做什么

| 部件         | 形态                                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **镜像**     | `~/.dsh/fhcxt/<sessionId>/context.json`——即将发出去的消息，按顺序排列，每条带持久 id。模型用自己顺手的工具改它。                                                            |
| **编辑**     | 落成 durable surface replacement，也就是 DSH 自己压缩历史用的那套操作，因此可回放、在对话里看得见。按位置解析、不按数字盲推；会把 tool call 和它的结果拆开的区间整条拒绝。  |
| **提示**     | 一行 user 消息，只出现在该整理的步或带 status 的步；其余步静默。                                                                                                            |
| **工具**     | `fhcxt`：`action: "survey"` 给出体积与块表，`action: "apply"` 接受 `folds`，`action: "recall"` 从 session log 取回折叠前的原文，一次调用完成折叠，不必先跑 shell 再改文件。 |
| **委派整理** | 可选：触发时由插件发一次辅助请求生成折叠区间，并走与文件编辑相同的校验路径落盘。                                                                                            |

除了你设的阈值，这里不替模型决定何时整理：插件给出触发原因、目标水位、折叠形状与缓存代价，由模型自己选。

## 安装

```bash
cd ~/.dsh/profiles/web            # 要挂载它的 profile
npm install dsh-freehand-context  # 或：npm install link:/path/to/this/checkout
```

bundle 自带的 `cordis.patch.yml` 会插入一个条目，所以装完就有文件、提示行和工具：

```yaml
- insert:
    - id: freehand-context
      name: dsh-freehand-context
      config:
        curateAtContext: 64000
        curateAimRatio: 0.125
```

它不带 preset、不带 persona、不带工具面——prompt 与工具仍由挂载的 profile 决定。要改配置，就在
profile 自己的 patch 层里按 id 覆盖；`config` 是整键替换，想留的字段必须重述。只想在某个 preset 里
用（而不是对所有 agent 生效），把那行 `disabled: true` 掉，再在 preset 的 `plugins` 里 `insert:` 一份。
所有字段可选，缺省为关闭或空；见[配置](docs/reference/config.md)。

回滚也是同一个工具：原文留在 session log 里，`fhcxt {action:"recall"}` 可读回——不传参列出所有折，
按 `fold` 取整折的原文条目，或按 `seq` 取某一条全文。不需要维护归档文件，也不需要额外的脚本或日志提取器。

## 要求

| 本包    | DSH                   |
| ------- | --------------------- |
| `0.2.x` | `>=0.2.2-rc.5 <0.4.0` |
| Node    | `>=20`                |

## 文档

- [快速开始](docs/quick-start/index.md)——安装、挂载、确认跑起来。
- [概念](docs/learn/index.md)——surface 与镜像、为什么编辑会变成 surface replacement、按位置解析的 id、提示行、块、折叠、`fhcxt` 工具、委派整理、边界。
- [参考](docs/reference/index.md)——每个配置字段、工具参数、每个导出。
- [CHANGELOG](CHANGELOG.md)。

## 测试

```bash
node --test test/
```

全离线：覆盖块表、折叠形状、计划校验、摘要检查、工具入口与提示行。

## 来源

衍生自 [overboming/dsh-freehand](https://github.com/overboming/dsh-freehand)（MIT，版权 © Zhang Chen）：
本包把它的 `index.js` 围绕 `fhcxt` 工具重写，并去掉了它原先插入的 Freehand preset——`complete` persona、
自带的 bash 工具、价格表都不在本 bundle 里。两者共同的源头是微软研究院的
[FreeHand](https://github.com/microsoft/FreeHand)（arXiv:2612.02442）。

## 许可

MIT，见 [LICENSE](LICENSE)。

---

[English](README.md)
