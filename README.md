# file-mcp

面向代码 Agent 的纯 Node.js 文本文件工具，使用 MCP 标准输入输出传输。源码用 TypeScript 编写。服务运行时不调用 Shell、外部可执行文件或第三方原生扩展。项目不维护文件内容缓存和磁盘索引。

## 启动与接入

使用 Node.js 24 或更高版本。在项目根目录安装并构建一次。

```sh
npm ci --ignore-scripts
npm run build
npm test
```

**工作区目录可选。** 每个服务进程只访问一个工作区，启动时确定其根目录。

- 省略目录时，运行 `node /绝对路径/file-mcp/dist/index.js`。服务使用启动时的当前工作目录（`process.cwd()`）。请确认客户端从目标项目目录启动服务。
- 显式指定目录时，运行 `node /绝对路径/file-mcp/dist/index.js /目标项目的绝对路径`。指定的目录优先，目录不存在或指向普通文件时启动失败。

两种方式都禁止通过 `..` 访问工作区外的路径，也禁止访问工作区内的符号链接。服务等待 MCP 客户端通过 stdin 发送请求，不会打印启动横幅。

### Codex 示例（使用当前工作目录）

```toml
[mcp_servers.file_mcp]
command = "node"
args = ["/Users/sirius/Code/demo/file-mcp/dist/index.js"]
```

### 支持 mcpServers 的客户端示例（指定工作区）

```json
{
  "mcpServers": {
    "file_mcp": {
      "command": "node",
      "args": ["/Users/sirius/Code/demo/file-mcp/dist/index.js", "/Users/sirius/Code/demo/file-mcp"]
    }
  }
}
```

两种配置都可以在 `args` 的第二项指定工作区，也可以省略该项。将 [USED.md](USED.md) 的内容合并到目标 Agent 的项目指令或全局提示词中，保留已有规则。构建后重启 MCP 服务或对应客户端，用 `tree` 核对工作区。工具名可能带有宿主添加的服务名前缀。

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

## 浏览与搜索

- 路径相对于启动时指定的工作区。Glob 始终匹配工作区相对路径，包含子目录时用 `**/*.ts`。目录遍历遵循分层 .gitignore，并默认跳过 node_modules、target、dist、build、.next、coverage 和 .cache。显式路径可以直接定位忽略项，.git 和符号链接不允许访问。
- `tree` 默认深度 2，范围 1–64。`tree`、`find`、`search` 的 `limit` 范围均为 1–2000，默认分别为 300、200、100。`offset` 从 0 开始，分别跳过可见目录项（不含根标题）、匹配文件、匹配行。`search` 设置 `filesOnly: true` 时按匹配文件分页。遇到 `[LIMIT] continue with offset=N` 时保留其余参数，使用返回的 `offset` 继续。输出预算可能使每页少于 `limit`。刚好满页且没有后续结果时无提示。
- `find` 和 `tree` 能列出非文本文件名。`stat` 仅读取文件或目录属性，返回 JSON，包含相对路径 `path`、类型 `type`（`file` 或 `directory`）、字节数 `size`、UTC 修改时间 `mtime` 和八进制权限字符串 `mode`。目录大小取自文件系统，不累加子项。
- `search` 按行匹配 `queries` 中的任一关键词，同一行只返回一次。`include` 限定文件，`exclude` 排除文件或目录，排除优先。`ignoreCase` 忽略大小写，`context` 可取 0–20，重叠上下文自动合并。每批并发扫描最多 8 个文件。`regex: true` 使用临时工作线程，含目录遍历限时 10 秒。

## 读取与修改

`read`、`edit`、`write` 都使用 `files` 数组，每次 1–32 项。`read` 行号从 1 开始，`start` 和 `end` 均包含在内。负 `start` 读取末尾最多 2000 行，此时省略 `end`。同一文件的普通区间合并显示。

从 `read`、`search` 或最新 `edit` 的 `行号#摘要|原文` 中复制完整锚点。示例锚点仅用于说明。每个文件的修改放进同一个 `edits` 数组，最多 500 项，全部引用修改前的位置。`op` 可取以下值。

| op | 参数与行为 |
|---|---|
| `replace` | 替换 `start` 到可选 `end` 的整行，包含首尾。`content` 为空字符串时删除。 |
| `insert_before`、`insert_after` | 在 `start` 行前或行后插入非空 `content`，省略 `end`。 |
| `replace_columns` | 从 `start` 行的 `column` 开始替换 `length` 个 Unicode 码点。`length` 为 0 时插入，`content` 为空字符串时删除指定内容。不能包含换行。 |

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

## 边界与写入行为

- 只保留最近 256 个文件的元数据版本和每个文件最多 10000 个已展示锚点。服务重启、锚点失效或版本冲突后重新读取。普通区间每个文件最多展示 2000 行，文本输出预算约 48K 个 UTF-16 代码单元。单文件写入或编辑上限 32 MiB，批量结果合计上限 64 MiB。
- 新文本写入用 UTF-8。已有文本支持 UTF-8、UTF-8 BOM 和带 BOM 的 UTF-16 LE/BE。保留 BOM，插入或替换的行使用原文第一种换行符。未知编码拒绝修改。扩展名、控制字符与解码校验用于识别非文本，不能覆盖所有二进制格式。
- write 可创建父目录，只写新文件或空文本。manage 支持 mkdir、move、copy、delete，移动和复制前检查全部目录内容，目标父目录需存在。只允许删除文本文件和空目录。复制目录中途失败可能留下部分副本。
- 写请求在服务进程内串行执行。edit 先校验整批，再逐个以同目录临时文件替换目标。多文件提交不提供事务回滚，失败时检查已写入清单。外部并发写入不受服务进程的队列约束。
