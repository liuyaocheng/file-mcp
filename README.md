# @rsddwqy/file-mcp

通过 MCP 为代码 Agent 提供 8 个文本文件工具，支持浏览目录、查找文件、查询属性、全文搜索、分段读取、精确编辑、创建文件和批量管理。

## 项目背景

公司开发环境对项目文件做了加密，只有 Node.js 进程获准读取这些文件。代码 Agent 自带的文件工具和命令行搜索工具因此可能无法读取源码。

file-mcp 让获准访问文件的 Node.js 进程在本地完成文件操作，通过标准输入输出（stdio）与 MCP 客户端通信。服务运行时不调用 Shell、外部搜索程序或第三方原生扩展，也不在磁盘上建立源码索引。使用前请确认 Node.js 已获授权，并遵守公司对源码传给客户端和模型的规定。

## 使用 `npx` 接入 MCP

需要 Node.js 24 或更高版本，并确保 MCP 客户端能找到 `npx`。首次运行时需要能从 npm 仓库下载包和依赖。无需克隆仓库或手动构建。

### 支持 `mcpServers` 的客户端

将下方配置合并到客户端的 MCP 配置中，把 `/absolute/path/to/project` 换成项目目录的绝对路径。

```json
{
  "mcpServers": {
    "file_mcp": {
      "command": "npx",
      "args": ["-y", "@rsddwqy/file-mcp", "/absolute/path/to/project"]
    }
  }
}
```

### Codex

如果客户端从目标项目目录启动服务，可省略工作区路径。在 Codex 的 `config.toml` 中加入以下配置。

```toml
[mcp_servers.file_mcp]
command = "npx"
args = ["-y", "@rsddwqy/file-mcp"]
```

要固定工作区，在包名后追加项目绝对路径。要固定版本，将包名替换为 `@rsddwqy/file-mcp@0.2.0`。

### 确认连接

也可以在项目根目录手动启动服务。

```sh
npx -y @rsddwqy/file-mcp
```

服务启动后会等待 MCP 请求，不打印启动横幅。手动运行可按 Ctrl+C 退出。通过客户端接入时，由客户端启动服务即可。保存配置并重新连接后，调用 `tree` 核对工作区，再用 `read` 读取一个已知文本文件。

每个服务进程只访问一个工作区。省略路径时使用启动目录（`process.cwd()`）。指定的目录不存在或指向普通文件时启动失败。服务拒绝访问工作区外的路径和工作区内的符号链接。

## 从源码运行

开发或本地调试时，在仓库根目录安装依赖并构建。

```sh
npm ci --ignore-scripts
npm run build
npm test
node dist/index.js /absolute/path/to/project
```

若要让客户端运行本地构建，将 `command` 设为 `node`，`args` 设为 `["/absolute/path/to/file-mcp/dist/index.js", "/absolute/path/to/project"]`。更新构建后重启服务。

## Agent 使用规则

可将随包提供的 [USED.md](USED.md) 合并到 Agent 的项目指令或全局提示词中，保留已有规则。工具名可能带有宿主添加的服务名前缀。

**访问边界**  提示词指导模型选择工具。若需强制执行，宿主还要限制内置通用读写、命令执行和其他文件工具，只为适用的非文本工具放行。服务无法替宿主禁用工具，也无法保证模型一定会切换工具。请在可信的本地工作区使用，避免其他进程同时替换路径或修改同一文件。

## 八个工具

| 工具 | 参数示例 |
|---|---|
| tree | `{"path":"src","depth":2,"offset":0,"limit":100}` |
| find | `{"pattern":["**/*.vue","**/*.java"],"offset":0,"limit":100}` |
| stat | `{"path":"src/App.vue"}` |
| search | `{"path":"src","queries":["UserService","getUser"],"include":["**/*.java"],"exclude":["**/generated/**","**/*Test.java"],"context":1}` |
| read | `{"files":[{"path":"src/App.vue","start":1,"end":30},{"path":"README.md","start":-5}]}` |
| edit | `{"files":[{"path":"src/App.vue","edits":[{"op":"replace","start":"4#ab12","content":"  <main />"}]}]}` |
| write | `{"files":[{"path":"notes/new.md","content":"# Notes\n"}]}` |
| manage | `{"action":"move","path":"notes/new.md","to":"notes/today.md"}` |

## 响应与错误

八个工具默认返回文本。传 `"format":"json"` 可同时得到 JSON 文本和 MCP `structuredContent`。成功结果带 `ok`。目录列表使用 `entries`，读取、搜索和批量操作使用 `results`。行记录包含 `line`、`text` 和可用的 `anchor`，片段另含 `segment`，命中位置另含 `match`。不同工具的计数和续页字段见下文。

`search`、`edit`、`write`、`manage` 支持 `compact: true`。文本搜索省略多余的汇总，编辑仅返回文件名和行数变化，写入与管理成功时只返回完成数量。需要新锚点时不要开启精简编辑。

服务端操作失败时提供错误码、原因和恢复提示。JSON 中对应 `code`、`message`、`hint`。`VERSION_CONFLICT` 需要重读，`COUNT_MISMATCH` 需要核对匹配次数，`INVALID_CURSOR` 可改用上一页的 `nextOffset`。批量读取允许部分成功，请检查每项的 `error`。输入参数结构错误由 MCP SDK 在执行前返回。

批量 JSON 的每个结果包含 `ok` 和 `status`。成功与失败并存时顶层标记 `partial: true`。读取允许部分成功，批量属性查询和管理遇到错误时顶层 `ok` 为 false。写入和编辑整批预检失败时，各目标为 `not_written`，原因见顶层 `error`。管理会标记 `failed` 和后续的 `skipped`。

目录遍历、大文件读取和搜索响应 MCP 取消请求。取消不会撤销已经落盘的操作，重试前请检查实际状态。列表、正文和预览在文本预算外另按序列化字节数控制 JSON 输出，目标上限为 256 KiB。

## 浏览与搜索

- 路径相对于启动时指定的工作区。Glob 始终匹配工作区相对路径，包含子目录时用 `**/*.ts`。目录遍历遵循分层 .gitignore，并默认跳过 node_modules、target、dist、build、.next、coverage 和 .cache。显式路径可以直接定位忽略项，.git 和符号链接不允许访问。
- `tree` 默认深度 2，范围 1–64。`tree`、`find`、`search` 的 `limit` 范围均为 1–2000，默认分别为 300、200、100。`offset` 从 0 开始，分别跳过可见目录项（不含根标题）、匹配文件、匹配行。`search` 设置 `filesOnly: true` 时按匹配文件分页。遇到 `[LIMIT] continue with offset=N` 时保留其余参数，使用返回的 `offset` 继续。输出预算可能使每页少于 `limit`。刚好满页且没有后续结果时无提示。
- `tree` 从子目录中间开始新页时补充 `[parent]` 路径，标题和补充路径均不计入 `limit`。结构化列表的每一项都给出工作区相对路径。
- `tree` 可用 `dirsOnly: true` 只显示目录，`exclude` 接受工作区相对 Glob。过滤后再分页。
- 三个分页工具可在第一页设置 `useCursor: true`。下一页使用返回的 `cursor`（JSON 中为 `nextCursor`），保持筛选条件，省略 `offset`，可调整 `limit`。游标一次有效，保留 2 分钟，进程最多保存 16 个。实际修改工作区或重启服务会使游标失效。试运行、预检失败和无变化编辑保留游标。`tree` 和 `find` 复用遍历器，单行 `search` 记录下一处命中行并利用大文件的稀疏位置续查。跨行搜索仍需重新匹配该文件。外部并发写入期间不保证一致快照。
- `find` 默认只列文件。`type` 可选 `file`、`directory`、`all`。`exclude` 优先于 `pattern`，`ignoreCase` 同时作用于这两组 Glob。`minSize` 和 `maxSize` 以字节为单位，包含端点。`maxDepth` 可取 1–256，1 表示仅直接子项。`modifiedAfter` 和 `modifiedBefore` 为带时区的 ISO 8601 时间，包含端点，精确到毫秒，例如 `2026-01-01T00:00:00Z`。
- `find.sort` 可选 `path`、`size`、`mtime`，`order` 可选 `asc` 或 `desc`。大小或时间相同时按路径升序排列。普通排序页只保留前若干项和续页判断所需的候选项。使用游标时保留完整排序结果。
- `stat` 传 `path` 或 `paths` 数组（1–32 项），返回相对路径、类型、字节数 `size`、UTC 修改时间 `mtime`、八进制权限字符串 `mode` 和普通文件的 `version`。目录大小取文件系统值。默认不读取内容，可以查询非文本文件。`details: true` 会读取文本并统计 `lines`、`encoding`、`bom`、`eol`（`LF`、`CRLF`、`mixed`、`none`）和 `finalNewline`。批量查询保留逐项成功或失败信息。
- `stat` 的 `digest: true` 流式计算普通文件原始字节的 SHA-256 十六进制摘要，包含 BOM 和换行符。`summary: true` 统计目录下可见的 `files`、`directories` 和文件总字节 `bytes`，遵循遍历忽略规则，不计起始目录。递归删除预检还会检查忽略项。
- `search` 按行匹配 `queries` 中的任一关键词，同一行只返回一次。`include` 限定文件，`exclude` 排除文件或目录，排除优先。`ignoreCase` 忽略大小写，`context` 可取 0–20，重叠上下文自动合并。每批并发扫描最多 8 个文件。`regex: true` 使用临时工作线程，含目录遍历限时 10 秒。
- `wholeWord` 按 Unicode 字母、组合标记、数字、下划线和 `$` 判断单词边界。`matchAll` 要求所有查询在同一行命中。`maxPerFile` 限制每个文件参与结果的匹配行数。`countOnly` 统计总匹配行数，搭配 `filesOnly` 可统计文件数。计数仍受 `maxPerFile` 限制，使用时省略所有分页参数。
- `column: true` 给出每行最靠前的命中列和长度，按 Unicode 码点计数，从 0 开始。超长命中行自动显示附近片段及锚点。检查 `segment` 的可见范围后可直接 `replace_columns`，命中超出片段时先补读。
- `multiline: true` 在单个文件内跨行匹配，CRLF 统一为 LF，正则启用 `m` 和 `s`。每个起始行只计一次，`matchAll` 要求起始行相同。列长只覆盖首行，后续最多 20 行作为上下文。工作线程限时 10 秒，超过 8 Mi 个 UTF-16 代码单元的文件会跳过并报告。
- `startLine`、`endLine` 限定每个文件的搜索区间，行号从 1 开始，包含首尾。`beforeContext`、`afterContext` 分别覆盖 `context`，范围 0–20。上下文可以包含相邻页的命中行，JSON 的 `matchLines` 仅列出消耗本页名额的行号。
- `occurrences: true` 接受一条单行查询，按文件分页，统计各文件中不重叠的出现次数。JSON 每项包含 `occurrences` 和 `version`，顶层 `occurrences` 为本页总次数。搭配 `countOnly: true` 返回总次数，省略分页参数。用于 `replace_text.expectedCount` 时请对整个文件按区分大小写的字面量查询，省略词边界、正则、行号区间和每文件上限。

```json
{"path":"src","queries":["oldName("],"occurrences":true,"format":"json"}
```

例如，下面的请求按文件大小降序列出 TypeScript 源文件，跳过测试文件。

```json
{"pattern":["**/*.ts"],"exclude":["**/*.test.ts"],"sort":"size","order":"desc","limit":20,"useCursor":true,"format":"json"}
```

## 读取与修改

`read`、`edit`、`write` 都使用 `files` 数组，每次 1–32 项。`read` 行号从 1 开始，`start` 和 `end` 均包含在内。负 `start` 读取末尾最多 2000 行，此时省略 `end`。同一文件的普通区间合并显示。

批量读取截断后，`continueWith` 指向最早未读完的文件。把 `remaining` 原样作为下一次 `read.files`，可以保留尚未读取的行区间和其他文件。`nextLine` 指出续读行号，分段结果用 `results[i].nextColumn` 继续。普通预览的超长行会标记 `truncated`，从该行的 `nextColumn: 0` 开始按列读取。

从 `read`、`search` 或最新 `edit` 的 `行号#摘要|原文` 中复制完整锚点。示例锚点仅用于说明。每个文件的修改放进同一个 `edits` 数组，最多 500 项，全部引用修改前的位置。`op` 可取以下值。

| op | 参数与行为 |
|---|---|
| `replace` | 替换 `start` 到可选 `end` 的整行，包含首尾。`content` 为空字符串时删除。 |
| `insert_before`、`insert_after` | 在 `start` 行前或行后插入非空 `content`，省略 `end`。 |
| `replace_columns` | 从 `start` 行的 `column` 开始替换 `length` 个 Unicode 码点。`length` 为 0 时插入，`content` 为空字符串时删除指定内容。不能包含换行。 |
| `replace_text` | 精确替换全部非重叠的 `oldText`，按字面写入 `newText`。`expectedCount` 是必填正整数，实际次数必须一致。 |
| `replace_range` | 以两个整行锚点 `start`、`end` 指定范围。从 `startColumn`（包含）到 `endColumn`（不含），按从 0 开始的 Unicode 码点计数。`content` 可跨行，空字符串删除。与同一批次的其他操作不可占用同一行。 |
| `append`、`prepend` | 在文件尾部、头部写入非空 `content`，按原换行风格处理，不自动补分隔符。先读取或传入文件 `version`。同一文件可按顺序组合这两种操作，不能与其他操作混用。 |

### 精确替换与预览

先用 `read` 或带正文的 `search` 观察当前文件版本，也可在 `files` 项中显式传入 `stat` 返回的 `version`。同一个文件的 `replace_text` 只与其他精确替换组合，全部按原文匹配，不级联。每文件最多 100000 处，不能重叠。跨行精确替换要使用实际换行符。

```json
{"dryRun":true,"format":"json","files":[{"path":"src/App.vue","edits":[{"op":"replace_text","oldText":"getUserInfo()","newText":"fetchUserInfo()","expectedCount":3}]}]}
```

`dryRun: true` 校验整批并返回差异预览，不写入文件。长行或大批量预览可能截断，请检查 `clipped`。正式提交时去掉 `dryRun`，建议将预览返回的各文件 `version` 一起提交。默认显示修改后最多 30 行，可用 `preview` 调整到 0–2000 行。预览差异不提供新锚点，写入成功后展示的行才可用于下一次编辑。

差异计算先对齐共同的首尾和纯增删，再使用 Myers 算法。混合修改超过 1024 步的计算预算时按整块显示，并标记 `clipped`，增删数量可能偏大。

纯删除后，若文件仍有内容，默认返回相邻行的新锚点，方便继续编辑。

### 分段处理超长行

普通预览超过 4096 个 UTF-16 代码单元时会截断。指定相同的正数 `start` 和 `end` 可读取预算内的整行。使用 `column` 可直接读取片段，`length` 默认 4096，范围 1–8192。列号从 0 开始，按 Unicode 码点计数，`🙂` 占一列。

例如，若第 2 行以 `A🙂中文` 开头，下面的请求读出 `🙂中`。

```json
{"files":[{"path":"data.txt","start":2,"end":2,"column":1,"length":2}]}
```

`[SEGMENT]` 给出起始列、实际长度和整行总长度。若有 `[LIMIT] continue with column=N`，保持行号不变并用 `column=N` 继续。片段锚点基于整行，只允许在已读取的列范围内做局部修改。相邻片段可合并使用。下面的 `edit` 把 `中` 改成 `国`，`column` 始终相对原行开头。

```json
{"files":[{"path":"data.txt","edits":[{"op":"replace_columns","start":"2#ab12","column":2,"length":1,"content":"国"}]}]}
```

首次分段读取会流式计算整行锚点和稀疏字节位置。后续读取相同版本时按位置取片段。进程内最多记录 32 行，文件版本变化后重新计算。

超过 256 KiB 的文件在按行读取和普通搜索时也会记录行号到字节位置的映射。每 512 行和读取块边界记录位置，每文件最多 4096 个位置，进程最多保留 32 个文件。索引跟随版本失效，仅存元数据。

### 创建和填充文件

`write` 支持顶层 `dryRun: true`，仅预检路径、内容、编码和大小，返回各文件的预计字节数，不创建目录。每项可选 `encoding`（`utf-8`、`utf-8-bom`、`utf-16le`、`utf-16be`，UTF-16 带 BOM），`eol` 可选 `LF` 或 `CRLF`。省略时保留输入的换行符，已有空文本保留原编码。

```json
{"dryRun":true,"files":[{"path":"notes/new.txt","encoding":"utf-8-bom","eol":"CRLF","content":"示例\n"}]}
```

## 批量管理

`manage` 接受单个操作或 `actions` 数组（1–32 项），按顺序执行。失败后停止，结果按 `done`、`failed`、`skipped` 标明各项状态。下面的请求复制脚本、自动创建目标父目录并开启执行权限。

```json
{"actions":[{"action":"copy","path":"scripts/start.sh","to":"out/bin/start.sh","createParents":true},{"action":"chmod","path":"out/bin/start.sh","executable":true}],"format":"json"}
```

- 顶层 `dryRun: true` 按顺序模拟操作，成功项为 `preview`。JSON 返回涉及的文件和目录数。源文件可传 `version` 校验版本，适用于复制、移动、删除和更改执行位。目录没有文件版本。预演不会写入或锁定路径，正式执行仍会重新校验。
- `mkdir` 可创建缺失的父目录。`move` 和 `copy` 必须传 `to`，`createParents` 默认关闭。目标必须不存在。
- `chmod` 仅操作普通、没有多个硬链接的文本文件。`executable: true` 为有读取权限的用户类别增加执行位，`false` 清除执行位。权限行为取决于操作系统。
- `delete` 默认仅删除文本文件或空目录。显式传 `recursive: true` 时先检查整个目录，包含被忽略项。发现二进制、链接或保留路径即拒绝。通过后按检查清单逐项删除。工作区根目录始终禁止修改。

## 边界与写入行为

- 只保留最近 256 个文件的元数据版本和每个文件最多 10000 个已展示锚点。服务重启、锚点失效或版本冲突后重新读取。普通区间每个文件最多展示 2000 行，文本输出预算约 48K 个 UTF-16 代码单元。单文件写入或编辑上限 32 MiB，批量结果合计上限 64 MiB。
- 新文本默认使用 UTF-8。已有文本支持 UTF-8、UTF-8 BOM 和带 BOM 的 UTF-16 LE/BE。编辑保留 BOM，插入或替换的行使用原文第一种换行符。未知编码拒绝修改。扩展名、控制字符与解码校验用于识别非文本，不能覆盖所有二进制格式。
- `write` 自动创建父目录，只写新文件或空文本。批量 `edit`、`write` 的 JSON 响应逐个列出目标状态。目录复制和递归删除发生中途 I/O 错误时可能只完成部分操作。
- 写请求在服务进程内串行执行。edit 先校验整批，再逐个以同目录临时文件替换目标。多文件提交不提供事务回滚，失败时检查已写入清单。外部并发写入不受服务进程的队列约束。

## 验证与性能测试

`npm test` 构建并使用临时工作区通过 MCP 标准输入输出测试八个工具。`npm run bench` 使用 512 个文件，`npm run bench:large` 使用 10000 个文件、预热 3 次、采样 5 次。基准验证全量游标、排序前 10 项、搜索计数和续页、大文件跳行及长行分段。输出往返耗时 p50/p95（毫秒）与服务进程峰值 RSS（MiB）。测试结束自动清理临时目录。
