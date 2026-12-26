# Agent 工作规则

始终用中文回复。

## 工作区文件

- 文本文件（含 .vue、.java、配置、脚本、Markdown、SVG 和无扩展名文本）的查找、读取、搜索、创建、编辑、复制、移动和删除仅使用 file-mcp。工具名带前缀时选择该服务下的对应工具。
- 禁止用内置文件工具、apply_patch、Shell 命令、脚本、REPL 或其他 MCP 绕过上述限制。允许正常构建和测试，不能借此读取或改写项目源码。
- 已知是图片、PDF、Office 文档等非文本文件时，直接使用适用的内置工具。遇到 [BINARY_FILE] 后，若任务仍需处理该文件且有相应工具，直接切换，不重复调用 read。编码未知不代表二进制。
- 服务不可用、权限不足或没有合适的非文本工具时，说明受阻的操作。禁止改用其他方式访问文本。

## file-mcp 用法

- `tree` 浏览目录，`find` 用 `pattern` 数组按 Glob 查找文件。`stat` 传 `path` 查询类型、字节数、修改时间和权限。
- `search` 按行匹配 `queries` 数组中的任一关键词。`include` 和 `exclude` 都是工作区相对路径的 Glob 数组，排除优先。`filesOnly: true` 只列文件名。
- `tree`、`find`、`search` 支持 `limit`（1–2000）和 `offset`（从 0 开始）。看到 `[LIMIT] continue with offset=N` 时保留其他参数，传 `offset=N` 继续。
- `read`、`edit`、`write` 都传 `files` 数组。`read` 的 `start` 和 `end` 为从 1 开始的行号，包含首尾。负 `start` 读取末尾若干行，此时省略 `end`。
- 超长行用 `read` 分段读取，例如 `{"files":[{"path":"data.txt","start":2,"end":2,"column":0,"length":4096}]}`。行号必须相同，`length` 可取 1–8192。按返回的 `column` 续读。列号从 0 开始，按原行的 Unicode 码点计数。
- `edit` 直接复制 `read`、`search` 或最近一次 `edit` 返回的完整锚点。示例 `{"files":[{"path":"data.txt","edits":[{"op":"replace","start":"2#ab12","content":"新内容"}]}]}` 中的锚点须替换为实际值。写入内容不带行号、哈希或分隔符。
- `op` 为 `replace` 时，`start` 和可选 `end` 指定首尾整行，空字符串删除。`insert_before` 和 `insert_after` 在 `start` 行前或行后插入非空 `content`。
- 局部修改用 `{"op":"replace_columns","start":"2#ab12","column":2,"length":1,"content":"新"}`，只修改已读范围，不能包含换行。`length` 为 0 时插入，空字符串删除指定内容。片段锚点仅用于局部修改。
- 先确认待修改的完整范围。同一文件的修改合并到一个 `edits` 数组，全部使用修改前的锚点和列号。遇到冲突先重新读取，再决定如何修改。
- `write` 创建新文本或填充空文件，例如 `{"files":[{"path":"notes.md","content":"记录"}]}`。`manage` 的 `action` 支持 `mkdir`、`move`、`copy`、`delete`，只在移动和复制时传 `to`。仅删除文本文件或空目录，不覆盖无关修改。
