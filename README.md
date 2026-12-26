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

两种配置都可以在 `args` 的第二项指定工作区，也可以省略该项。把 [AGENTS.md](AGENTS.md) 的内容合并到目标 Agent 的项目指令或全局提示词中，保留已有规则。重启对应客户端后，用 tree 查看根目录，核对实际工作区。工具名可能由宿主添加服务名前缀。

**访问边界**  提示词指导模型选择工具。若需强制执行，宿主还要限制内置通用读写、命令执行和其他文件工具，只为适用的非文本工具放行。服务无法替宿主禁用工具，也无法保证模型一定会切换工具。请在可信的本地工作区使用，避免其他进程同时替换路径或修改同一文件。

## 七个工具

| 工具 | 参数示例 |
|---|---|
| tree | `{"path":"src","depth":2}` |
| find | `{"pattern":["**/*.vue","**/*.java"]}` |
| search | `{"queries":["UserService","getUser"],"path":"src","context":1}` |
| read | `{"files":[{"path":"src/App.vue","start":1,"end":30},{"path":"README.md","start":-5}]}` |
| edit | `{"files":[{"path":"src/App.vue","edits":[{"replace":{"start":"4#ab12","content":"  <main />"}}]}]}` |
| write | `{"path":"notes/new.md","content":"# Notes\n"}` |
| manage | `{"action":"move","path":"notes/new.md","to":"notes/today.md"}` |

## 搜索与编辑

- 路径相对于启动时指定的工作区。Glob 始终匹配工作区相对路径，包含子目录时用 `**/*.ts`。目录遍历遵循分层 .gitignore，并默认跳过 node_modules、target、dist、build、.next、coverage 和 .cache。显式路径可以直接定位忽略项，.git 和符号链接不允许访问。
- search 支持 include、ignoreCase、context、limit 和 regex。按行匹配任一关键词，同一行只返回一次，合并重叠上下文。每批并发扫描最多 8 个文件。正则使用临时工作线程，单次查询含目录遍历限时 10 秒。find 和 tree 能列出图片等非文本文件名。
- read 和 search 返回 `行号#摘要 | 原文`。示例锚点 4#ab12 仅用于展示，请从当前会话实际结果复制。replace 可传 end，首尾行均替换。空内容删除。插入示例为 `{"insert":{"after":"4#ab12","content":"  <footer />"}}`，也可用 before。edit 以完整行为单位，保留原文件末尾换行习惯。修改同一个文件的操作放在同一个 edits 数组中。
- 只保留最近 256 个文件的元数据版本和每个文件最多 10000 个已展示锚点。服务重启、锚点失效或版本冲突后重新读取。每次读取默认最多展示 2000 行，文本输出预算约 48K 个 UTF-16 代码单元。超过 4096 个代码单元的行只显示预览，不提供编辑锚点。单文件编辑上限 32 MiB，批量结果合计上限 64 MiB。
- 新文本写入用 UTF-8。已有文本支持 UTF-8、UTF-8 BOM 和带 BOM 的 UTF-16 LE/BE。保留 BOM，插入或替换的行使用原文第一种换行符。未知编码拒绝修改。扩展名、控制字符与解码校验用于识别非文本，不能覆盖所有二进制格式。
- write 可创建父目录，只写新文件或空文本。manage 支持 mkdir、move、copy、delete，移动和复制前检查全部目录内容，目标父目录需存在。只允许删除文本文件和空目录。复制目录中途失败可能留下部分副本。
- 写请求在服务进程内串行执行。edit 先校验整批，再逐个以同目录临时文件替换目标。多文件提交不提供事务回滚，失败时检查已写入清单。外部并发写入不受服务进程的队列约束。
