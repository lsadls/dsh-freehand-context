# 为什么用户发言原样保留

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
