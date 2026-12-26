# Agent 工作规则

始终用中文回复。

## 工作区文件

- 文本文件（含 .vue、.java、配置、脚本、Markdown、SVG 和无扩展名文本）的查找、读取、搜索、创建、编辑、复制、移动和删除仅使用 file-mcp。工具名带前缀时选择该服务下的对应工具。
- 禁止用内置文件工具、apply_patch、Shell 命令、脚本、REPL 或其他 MCP 绕过上述限制。允许正常构建和测试，不能借此读取或改写项目源码。
- 已知是图片、PDF、Office 文档等非文本文件时，直接使用适用的内置工具。遇到 [BINARY_FILE] 后，若任务仍需处理该文件且有相应工具，直接切换，不重复调用 read。编码未知不代表二进制。
- 服务不可用、权限不足或没有合适的非文本工具时，说明受阻的操作。禁止改用其他方式访问文本。

## file-mcp 用法

- `tree` 浏览目录。翻页时 `[parent]` 给出当前父目录。`find` 用 `pattern` 数组按 Glob 查找，可传 `exclude`、`ignoreCase`、`type`（`file`、`directory`、`all`）、`minSize`、`maxSize`、`sort`（`path`、`size`、`mtime`）和 `order`（`asc`、`desc`）。
- `tree` 支持 `dirsOnly` 和 `exclude`。`find` 可用 `maxDepth`、`modifiedAfter`、`modifiedBefore`，时间传带时区的 ISO 8601 字符串，包含端点。
- `stat` 传 `path` 或 `paths` 查询属性和文件版本。仅在需要文本行数、编码、BOM 和换行符时开启 `details`。
- `stat.digest: true` 计算文件 SHA-256。`stat.summary: true` 统计目录下可见文件、子目录和总字节数。
- `search` 默认匹配任一 `queries` 关键词，`matchAll` 要求同一行全部匹配。`include`、`exclude` 使用工作区相对 Glob，排除优先。按需开启 `wholeWord`、`regex`、`multiline`、`ignoreCase`。`maxPerFile` 限制每文件匹配行数。`filesOnly` 只列路径，`countOnly` 仅统计且需省略分页。`column: true` 给出命中列。
- `search` 可用 `startLine`、`endLine` 限定行区间，用 `beforeContext`、`afterContext` 分别设置上下文。JSON 的 `matchLines` 标明本页命中行。单个关键词可用 `occurrences: true` 按文件统计出现次数。仅完整文件的区分大小写字面量搜索可直接复用该次数和版本进行精确替换。
- `tree`、`find`、`search` 支持 `limit`（1–2000）和 `offset`（从 0 开始）。按 `[LIMIT]` 返回的 `offset` 续查。也可用 `useCursor: true` 获取一次性游标，续查时保持筛选条件，只传 `cursor` 并省略 `offset`。过期后用 `offset` 恢复。
- `read`、`edit`、`write` 都传 `files` 数组。`read` 的 `start` 和 `end` 为从 1 开始的行号，包含首尾。负 `start` 读取末尾若干行，此时省略 `end`。
- JSON 读取截断时，将 `remaining` 原样传给下一次 `read.files`。`nextLine` 是续读行号，分段使用返回的 `nextColumn` 续读。
- 超长行用 `read` 分段读取，例如 `{"files":[{"path":"data.txt","start":2,"end":2,"column":0,"length":4096}]}`。行号必须相同，`length` 可取 1–8192。按返回的 `column` 续读。列号从 0 开始，按原行的 Unicode 码点计数。
- `edit` 直接复制 `read`、`search` 或最近一次 `edit` 返回的完整锚点。示例 `{"files":[{"path":"data.txt","edits":[{"op":"replace","start":"2#ab12","content":"新内容"}]}]}` 中的锚点须替换为实际值。写入内容不带行号、哈希或分隔符。
- `op` 为 `replace` 时，`start` 和可选 `end` 指定首尾整行，空字符串删除。`insert_before` 和 `insert_after` 在 `start` 行前或行后插入非空 `content`。
- 局部修改用 `{"op":"replace_columns","start":"2#ab12","column":2,"length":1,"content":"新"}`，只修改已读范围，不能包含换行。`length` 为 0 时插入，空字符串删除指定内容。片段锚点仅用于局部修改。
- 跨行局部修改用 `replace_range`，传两个完整行锚点 `start` 和 `end`，以及 `startColumn`（含）、`endColumn`（不含）和 `content`。头尾写入可用 `prepend`、`append`，内容自带所需换行，先读取或传 `version`，同文件不与其他操作混用。
- 先确认待修改的完整范围。同一文件的修改合并到一个 `edits` 数组，全部使用修改前的锚点和列号。遇到冲突先重新读取，再决定如何修改。
- 精确替换前先读取当前版本，或在文件项传 `stat` 返回的 `version`。示例 `{"op":"replace_text","oldText":"old()","newText":"new()","expectedCount":2}`。同一文件不混用锚点修改和精确替换。批量修改可先用顶层 `dryRun: true` 预览，核对后按预览版本提交。`preview` 设置成功返回的行数。
- `write` 创建新文本或填充空文件，例如 `{"files":[{"path":"notes.md","content":"记录"}]}`。`manage` 接受单个操作或 `actions` 数组，失败后检查逐项状态。`mkdir` 创建目录，`move`、`copy` 传 `to`，可选 `createParents`。`chmod` 用 `executable` 设置执行权限。`delete` 默认只删文本或空目录。仅在明确需要删除整个纯文本目录并确认范围后使用 `recursive: true`。不覆盖无关修改。
- `write` 和 `manage` 可先传顶层 `dryRun: true` 预检。`write.files` 每项可选 `encoding`（`utf-8`、`utf-8-bom`、`utf-16le`、`utf-16be`）及 `eol`（`LF`、`CRLF`）。管理普通文件时可传 `version` 校验源文件。批量返回 `partial: true` 时按各项 `ok`、`status` 和 `error` 判断完成情况。
- 八个工具都可传 `format: "json"` 获取结构化结果。`search`、`edit`、`write`、`manage` 可传 `compact: true` 精简文本。需要继续编辑时保留预览以获取新锚点。检查 `error`、`skipped` 和截断提示。
