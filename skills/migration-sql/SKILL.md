---
name: migration-sql
description: 使用 Migration SQL Studio 编写静态 PHP migration，或转换 PHP、PostgreSQL 16/18、MySQL 5.7/8.0/8.4 文件。适用于模板、结构与种子分文件的 SQL 逆向、SQL 跨库与跨版本转换、语义核对及文件保护；不执行 PHP 或数据库迁移。
---

# 静态迁移编写与转换

## 确定输入和目标

1. 读取 `migration_capabilities` 和当前 MCP `tools/list`。复用用户已提供的来源格式、版本、输出格式、版本和路径；SQL 侧版本必须明确，PHP 侧省略。PG 版本为数字 `16/18`，MySQL 为字符串 `5.7/8.0/8.4`。
2. 输入选择 `inputDir` 或 `sourceFiles`，两者互斥。目录递归保留子路径；文件数组可含一个或多个绝对路径，同名输出冲突须处理。一个批次只使用一种 SQL 方言和版本。
3. 需要 PHP 声明、类型、数据、重建或比较边界时，读取 `migration://guide`。SQL 来源另外核对 `capabilities.reverse` 或 `capabilities.mysqlReverse`。选择新模板时读取 `migration://templates`，再调用 `migration_template` 取内容。

优先使用 `migration_conversion_preview` / `migration_conversion_convert`：传 `sourceFormat/targetFormat`、SQL 侧的 `sourceVersion/targetVersion`、输入选择、`outputDir` 和默认 `guard:true`。原方向入口仍可用；省略 dialect 的旧调用按 PostgreSQL 解释，MySQL 必须明确 `dialect:'mysql'`。

## 编写 PHP

1. 根据现有模型和用户要求确定表名、字段类型与长度、NULL/default、主键、索引及业务含义。金额单位、状态、租户与审计契约不从模板推断；仅对实质影响结果的缺失信息请求决策。
2. 新文件统一使用 `SqlStudio\Migrations\Migration`、`SqlStudio\Schema\Blueprint`、`SqlStudio\Schema\Schema`。IDE 需求先读 `migration://ide-sdk`，再导出到迁移输入目录之外。SDK 只供索引，不在迁移中加入 require/autoload。
3. 用 `up()` 写声明。初始数据放在唯一的 public、非 static、无参数 `data()`，方法体仅返回静态字面量。单表无键行列表要求唯一 create；多表使用表名到行列表的映射，每个目标须在本文件唯一创建且最终存在，或对应唯一 `Schema::seed` 完整结构参考。seed 只输出 INSERT，不产生 DDL 或重置序列，自增列必须逐行明确提供 ID；现库记录与约束仍需实际核实。保持表键、行和字段值，不靠删行处理错误。
4. `config('key')` 使用显式 JSON 字符串映射，不执行项目配置或读取 `.env` 推断。新模板 `exists_drop=false`；只有明确需要重建才设 true，并报告实际 DROP 目标。正常 `down()` 不转换。
5. 用 `migration_validate` 检查单份 PHP，再预览整个批次。另存内置模板使用 `migration_write_template`，同名路径不覆盖。

PostgreSQL 来源的默认 public 结构引用使用简洁名称；非默认 schema 保留。只修改结构名称，不全局替换业务字符串。新 PHP 使用 `id()` 等自增声明，统一省略 startingValue；回编起点按本文件显式 ID 的最大值加 1 推导，最低为 1。旧 PHP 的显式起点继续兼容读取，SQL → SQL 保留原起点；sequenceType 按来源保留。PG 普通自增使用有符号整数、显式序列和 OWNED BY。MySQL 使用 AUTO_INCREMENT 及自身类型；不能将两库取号行为视为完全等价。

## 转换与核对

1. 调用统一 preview，只读预检整个批次。只有 INSERT 的 SQL 须同时选入对应结构，或使用包含两者的目录；遇到 UNRESOLVED_SQL_TABLE 先补全本批输入。同目录且已选的 `xxx.sql` 与 `xxx-seeders.sql` 精确配对优先，其余要求同名表结构唯一一致；歧义时缩小选择范围，不补读未选邻居或猜文件新旧。SQL → PHP 每份 SQL 对应一个同名 PHP，种子文件使用 seed 参考并保留自己的 data；结构文件不混入独立种子。SQL → SQL 保留 SQL 原名。
2. 逐份阅读 diagnostics、warnings、summary 和 verification。核对实际 DDL 的表、列、主键、索引、外键、注释、自增/序列、DROP 和数据统计；`referenceTables` 单列参考表，`schemaDependencies` 核对结构来源及 sourceHash。源已有 DROP 明确保留在 up 中，保持 DROP 间顺序；源无 DROP 或数据不补造。
3. SQL → PHP 未改变起点时要求 `semanticEqual:true`；重算起点时检查 `kind:normalized-auto-increment`、`semanticEqual:null`、`normalizedSemanticEqual:true`，逐项报告 normalizations 的原值、新值及 AUTO_INCREMENT_START_OMITTED 提示。PG 隐式取号值可能改变，不能宣称原始数据语义等价。同库 SQL → SQL 仍要求 `semanticEqual:true`。跨库检查来源 `sourceRoundTrip.semanticEqual:true`、目标 `syntaxValid:true` 和 `semanticEqual:null`，并说明兼容差异。空白、类型别名、默认 public、COMMENT 位置和受支持 DDL 重组可规范化；不承诺原文逐字一致。
4. 全批预览通过后，在用户已授权的本地输出范围，以相同选项调用 convert。报告实际 written/skipped、输出和备份目录、统计、警告以及尚未验证的数据库行为。

未知 PHP / SQL、无法表达的选项或无法保持的语义必须返回诊断。修复为明确支持的声明，或说明需要扩展能力；不能跳过语句、删字段/数据、加入 raw SQL 或用 AI 输出绕过检查。

## MySQL 与跨库限制

- 逆向自增须为 id 单字段整数主键，种子明确提供正整数 ID。只支持 InnoDB；省略 ENGINE 的源按 InnoDB 解释并警告。
- MySQL 5.7 TIMESTAMP 必须显式 NULL，或 NOT NULL 加 DEFAULT；5.7 拒绝 DESC 索引和 0900 排序规则。未知 SET、可执行注释、逆向 CHECK、表达式/前缀索引、分区等按诊断处理。
- MySQL 生成 SQL 保存原 SQL mode，追加 NO_BACKSLASH_ESCAPES / NO_AUTO_VALUE_ON_ZERO，设置 utf8mb4，尾部恢复 SQL mode；字符集不恢复。DDL 隐式提交，不能承诺整批数据库回滚。
- MySQL ON UPDATE 转 PG、含时间字面值但缺来源时区的 TIMESTAMP 转 PG 会拒绝。字符集/排序/存储选项移植会警告。独立 PG 序列或不明确的命名空间映射不自动丢弃或推断。

## 文件基线与 AI

预检测比较上次成功记录的源/输出双哈希、结构依赖哈希及转换选项，写出前复查是否并发修改。文件模式保持已登记文件全部入选；冲突时报告改动、删除、遗漏或版本差异。用户明确要求替换旧结果时，可用 `guard:false` 重新预览，再由工具备份后生成并报告备份路径。不得通过删除清单或自动关闭 guard 掩盖冲突。`guard` 保护本地文件，`exists_drop` 决定生成 SQL，二者独立。

可选 AI 排版由桌面或 CLI 配置，默认关闭，预览也可能请求模型。小文件整份发送；大文件仅分块发送完整结构，INSERT / PHP data 原样保留本地，单个超大结构原样保留并报告。按结果的 strategy、保留数量和 applied 报告实际处理范围；失败整批不写，不自动重试请求，手动重试可复用已验缓存块。端点、超时及容量限制读取 `docs/mysql-and-ai.md`。MCP 不接收 AI 配置或密钥，不向用户索取聊天中的明文密钥。AI 仅允许通过本地 token / PHP 回编复核的排版和普通注释，不能改变业务结构、值或提高跨库等价保证。

## 无 MCP 与交付边界

无 MCP 时，在源码或便携目录读取 `docs/migration-guide.md`、`docs/mysql-and-ai.md` 和 CLI `--help`，走相同的预览、诊断、转换流程。未连接 MCP 不虚构调用结果。

每次交付区分静态转换、语义比较、文件写出和真实数据库执行。此工具不执行 PHP 或 SQL，不连接数据库；实际数据库导入另按任务范围处理。

这是随软件交付的可安装技能。文件存在不代表已在 AI 客户端安装或启用，须通过客户端技能发现核实。独立安装后优先使用 MCP 资源获取指南和模板。
