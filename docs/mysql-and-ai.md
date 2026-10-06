# MySQL、多格式与 AI 辅助

本指南对应 0.8.2 源码功能。语法与往返检查不等同于真实数据库导入，也不替代 IDE / 桌面界面验收。

## 格式与版本选择

转换工作台左右分别选择来源和输出。PHP 无需版本；PostgreSQL 选择 `16` / `18`；MySQL 选择 `5.7` / `8.0` / `8.4`。两侧 SQL 可以是不同数据库，也可以是同一数据库的不同版本。中间箭头交换方向，不触发转换。

所有转换方向都支持文件夹、单文件、多文件。目录模式递归读取当前来源格式的扩展名并保留子目录；文件模式读取明确选择的路径。同一批次只能选择一种来源 SQL 方言和版本，混合目录应分批转换。SQL → SQL 保留原 `.sql` 文件名，必须写往允许的独立输出位置。

| 路径 | 静态验证与含义 |
| --- | --- |
| PHP → SQL | 编译受支持的声明和初始数据，按目标方言及版本检查 |
| SQL → PHP | SQL → PHP → 同库 SQL；未改变起点时 `semanticEqual: true`，重算起点时 `semanticEqual: null`、`normalizedSemanticEqual: true` 并列出差异 |
| 同库 SQL → SQL | 来源先通过往返，再按输出版本重新生成并比较，`syntaxValid: true`、`semanticEqual: true` |
| 跨库 SQL → SQL | 来源先通过往返，生成目标 SQL 并检查目标语法，`syntaxValid: true`、`semanticEqual: null` |

所有路径的 `databaseExecuted` 均为 `false`。跨库转换会附 `CROSS_DATABASE_REVIEW_REQUIRED`，需在目标库核对字符排序、唯一值比较、时间范围和时区、自增与 DDL 事务行为。它不是完整数据库迁移器。

SQL → PHP 使用不含 `startingValue()` 的声明，回编依据本文件显式 ID 推导起点，最低为 1；空结构从 1 开始。原序列 START 或 MySQL AUTO_INCREMENT 因此变化时报告 `AUTO_INCREMENT_START_OMITTED`，`normalizations` 列出原起点和新起点。源 SQL 中由 PostgreSQL 序列隐式取得的 ID 也可能变化，不能声称原始数据语义完全等价。SQL → SQL 的内部转换保留原起点，不应用此模板简化；旧 PHP 手写的显式起点仍兼容读取。

### 结构和种子数据分文件

SQL → PHP / SQL → SQL 均可从同批所选文件引用建表结构。仅包含 INSERT 的 `demo-seeders.sql` 需同时选择结构文件，或选择包含两者的文件夹；单独选择且缺少结构时返回 `UNRESOLVED_SQL_TABLE`，应补充输入，而不是删除数据行。

工具优先配对同目录且已选的 `demo.sql` 与 `demo-seeders.sql`，其余情况要求同名表结构唯一一致；多个相同结构来源全部记录为依赖，不同结构有歧义则中断。只读取本批选择范围，不自动查找邻居或旧备份。目录模式会扫描普通业务备份子目录，出现歧义时可改用文件模式明确选择。

每份源文件仍单独输出。种子 PHP 使用 `Schema::seed` 保存完整结构参考及 keyed `data()`，回编只产生 INSERT，不创建或删除表、不重置序列。结构文件不吸收独立种子的行。表、列、序列统计仅计实际 DDL，引用表另列为 `referenceTables`；`schemaDependencies` 记录来源及哈希并纳入文件保护。方法示例与限制见 [编写指南](migration-guide.md#schemaseed为既有表声明数据)。

## MySQL 支持范围

MySQL 使用锁定的 `node-sql-parser@5.4.0` 做语法解析，再用工具自己的精确词法和结构模型保留数值、字符串及选项。版本相关约束由工具补充校验；本地解析器不等于真实 MySQL 5.7 / 8.0 / 8.4 服务端执行。

支持范围包括常用 `CREATE TABLE`、`DROP TABLE`、索引、受支持的 `ALTER TABLE ADD`、主键、唯一约束、外键、表/列/索引注释、整数/字符/时间/JSON/二进制等类型、`AUTO_INCREMENT` 和字面量 `INSERT VALUES`。准确参数与限制读取 `migration_capabilities` 的 `dialects`、方法列表及 `mysqlReverse`。

PHP 声明继续使用 `SqlStudio`。MySQL 特有声明包括表或列的 `charset` / `collation`、表 `engine` / `rowFormat`、时间列 `useCurrentOnUpdate()`，以及受支持的文本和二进制类型。`useCurrent()` 仅提供插入默认值，`useCurrentOnUpdate()` 才表示 MySQL 的更新时间行为；目标 PostgreSQL 不会据此隐式建立触发器。

主要边界：

- 当前仅支持 InnoDB；源 SQL 省略 ENGINE 时按 InnoDB 解释并警告。
- 逆向自增列须为名为 `id` 的单字段整数主键；种子数据须明确提供正整数 ID。精确大整数按模型保留，不将 ID 转为近似浮点数；PHP 输出的起点按上述模板规则重算。
- MySQL 5.7 的 TIMESTAMP 必须显式 `NULL`，或显式 `NOT NULL` 且提供 `DEFAULT`；工具不猜服务器隐式时间规则。
- MySQL 5.7 拒绝 DESC 索引和 `_0900_` 排序规则。选择较低版本不是只替换 SQL 头部版本号。
- TEXT / BLOB / JSON 的非 NULL 默认值、逆向 CHECK、表达式或前缀索引、分区、动态查询、函数及触发器定义暂不支持。
- 所有 DDL 须在 INSERT 前，INSERT 不能交错回写已经离开的表；未知语句、未知选项和可执行注释会阻止输出。
- 无本工具包装的源 SQL 按标准反斜杠转义解释。普通文本 NUL 会拒绝；BLOB 的零字节使用十六进制字面量保留。

表/列上的 COMMENT 是数据库结构的一部分，需完整保留。普通 SQL 文本注释和空白允许规范化。遇到不支持的语法，应报告来源位置并修复或扩展明确能力，不能删去语句、字段或数据后宣称完整转换。

### MySQL 输出的会话包装

输出会保存原 `@@SESSION.sql_mode`，追加 `NO_BACKSLASH_ESCAPES` 和 `NO_AUTO_VALUE_ON_ZERO`，设置 `SET NAMES utf8mb4`，最后恢复原 SQL mode。这样字符串中的反斜杠和显式零值按生成器约定解释。字符集不会在脚本尾恢复；执行前应了解这对当前连接后续语句的影响。

`SET NAMES` 控制连接编码，不改变数据库默认的表字符集。未声明表字符集时沿用目标数据库默认值；需要明确保存中文及 emoji 时，在 PHP 中声明 `$table->charset('utf8mb4')`，并核对源 SQL 的字符集和排序规则。

逆向只识别本工具完整的 SQL mode 保存/恢复包装，以及支持的 `SET NAMES utf8mb4`；不接收任意 `SET`、客户端命令或可执行注释。脚本中途因错误停止时，尾部恢复语句可能未执行，需要由实际执行方处理会话状态。

MySQL DDL 会隐式提交，不能把整个建表脚本当作可事务回滚的操作。本地输出文件的备份与事务恢复只保护文件，不替代数据库备份或数据库回滚。

## 跨数据库边界

只对已经通过来源同库往返比较的模型转换，转换后的 SQL 仍需完整审查。

- MySQL `ON UPDATE CURRENT_TIMESTAMP` 无法由 PG 列默认值保真表示，会拒绝转换；需要单独明确应用或触发器设计。
- MySQL TIMESTAMP 的时间字面量依赖导出会话时区，当前没有来源时区映射，因此存在这类默认值或种子值时拒绝转 PG。没有字面量的受支持 TIMESTAMP 可映射为 `timestamptz` 并提示核对时区。
- MySQL 存储引擎、行格式、字符集和排序规则移往 PG 时给出移植警告，不保证相同排序或唯一约束比较行为。
- PG 归属整数主键的受支持序列可映射为 MySQL `AUTO_INCREMENT` 并保留起点，但并发取号、显式 ID 和重置行为有差异。独立序列、未知序列 DROP、列和序列宽度不一致会拒绝。
- 当前不自动推断 PG schema 与 MySQL database 映射；非默认命名空间需要先明确映射。不支持的类型、索引或约束不通过 raw SQL 绕过。

同库版本转换也受目标版本限制。例如 MySQL 8.4 中存在的 DESC 索引不能在选择 5.7 后静默丢掉排序方向。

## AI 辅助输出

AI 默认关闭。启用后填写：

| 字段 | 含义 |
| --- | --- |
| `endpoint` | OpenAI 兼容 Chat Completions 接口根地址或完整 `/chat/completions` 地址 |
| `model` | 该服务支持的模型名称，不由工具猜测 |
| `apiKey` | 当前会话使用的 Bearer API Key |
| `instructions` | 可选排版规范，例如“四空格缩进，保留现有普通注释” |
| `timeoutSeconds` | 每块请求超时，默认 `120`，可设为 `30`–`300` 的整数 |

端点接受 HTTPS，或本机回环地址的 HTTP；不接受 URL 中的账号、密码、查询参数或片段，不跟随重定向。地址为 `https://api.example.com/v1` 时会补成 `/v1/chat/completions`，完整端点保持原路径。这里是 OpenAI 兼容 API 协议，不是 OpenAPI schema 导入，也不是数据库连接。

请求携带 `model`、`messages`、`stream:false`，授权采用 Bearer。工具依据确定性输出大小选择处理方式，并发送所填输出规范。预览也会触发请求，使用前应选择允许接收相应内容的服务。API Key 不写入偏好、基线清单或转换结果；CLI 配置文件由使用者保管，工具不会替该外部文件消除密钥。

| 生成内容 | AI 处理与本地保留 |
| --- | --- |
| 不超过 16 KiB | `whole-file`：整份 PHP / SQL 发送给模型，可能包含初始化数据 |
| 大于 16 KiB | `structure-chunks`：按完整 SQL 结构语句或 PHP 结构语句分块，每块最多 16 KiB；INSERT / PHP `data()` 原样留在本地，不发送模型 |
| 单个结构超过块上限 | 保留该结构原文，计入 `preservedOversizedChunks`；不截断结构强行提交 |

大文件的数据内容不需要模型重新输出。完成的结构片段会与本地保留内容拼接，再进行整篇复核。单份内容上限为 32 MiB，单次响应上限为 2 MiB；这些按字节计算，不代表模型的 token 上限。

返回结果只允许排版和普通非执行注释变化。SQL 比较真实 token 与重要词法边界；PHP 比较 token 后再重新编译，必须生成与原来完全相同的 SQL。改变表列、类型、默认值、约束、数据、语句顺序、执行注释或影响解释的间隔均拒绝，整批不写出。AI 无法将不支持的 SQL 变成“已验证成功”；如需改变业务结构，应修改原声明并重新走确定性转换。

每块请求默认超时 120 秒，可在界面或配置中调整为 30–300 秒整数；这是单块上限，整个批次可能包含多块。内存缓存最多 256 项且总计 16 MiB，15 分钟过期；内容、接口和相关配置匹配时复用已验证块。某块失败后手动重试可复用此前已通过复核的块，工具不会自动发起重试请求产生额外费用。缓存不是持久基线，过期或退出程序后重新请求可能得到不同排版；已登记输出仍受哈希保护。

网络、服务端、超时或复核失败会给出具体块的诊断，整批不写出。结果区分 `strategy`、`totalChunks`、`requestedChunks`、`cachedChunks`、`preservedDataBytes` 和 `preservedOversizedChunks`。`applied:false` 表示没有块应用 AI，例如大文件只有需原样保留的内容；界面不会将这种情况称为已由 AI 整理。需要确定性原始结果时关闭 AI，再重新预览。

### CLI 配置

统一 CLI 示例：

```powershell
node src/cli.js preview --input "D:\migrations" --output "D:\sql\mysql84" --source-format php --target-format mysql --target-version 8.4 --ai-config "D:\private\ai-config.json" --json
```

配置文件可以不写 API Key：

```json
{
  "enabled": true,
  "endpoint": "https://api.example.com/v1",
  "model": "your-model-id",
  "timeoutSeconds": 120,
  "instructions": "四空格缩进，保留普通注释，不改变结构、数据和语句顺序。"
}
```

省略 `apiKey` 时从进程环境变量 `STUDIO_AI_API_KEY` 读取。只有 `enabled:true` 才启用；JSON 参数错误不会回显密钥。不要把真实密钥加入仓库或聊天记录。

MCP 的 12 个工具继续只提供本地确定性转换，不接受 AI 配置或 API Key。通过桌面或 CLI 使用 AI 辅助，避免密钥进入 MCP 调用历史。

## 统一 MCP 参数

`migration_conversion_preview` / `migration_conversion_convert` 接受左右格式与版本：

```json
{
  "sourceFormat": "mysql",
  "sourceVersion": "8.4",
  "targetFormat": "postgresql",
  "targetVersion": 16,
  "sourceFiles": ["D:\\sql\\demo.sql"],
  "outputDir": "D:\\sql\\pg16",
  "guard": true
}
```

PHP 侧省略版本；PG 版本为数字，MySQL 版本为字符串。目录模式用 `inputDir` 替代 `sourceFiles`，二者不可同时传入。先读取当前 `migration_capabilities` 与 `tools/list`，再预览并检查每份 diagnostics / warnings / verification。全批通过后，以相同选项在已授权的本地目录生成。

两侧格式或版本变化会改变基线。默认 `guard:true`；用户明确要替换旧结果时，先用相同配置预览，再通过工具备份后重建。不要删除清单绕过文件保护。CLI 的旧 `--pg-version` 和原方向 MCP 接口继续兼容 PostgreSQL。
