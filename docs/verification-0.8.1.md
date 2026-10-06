# 0.8.1：生成 PHP 不再包含 startingValue

日期：2026-09-25。本次为本地更新，未提交或发布 GitHub。

## 行为

- PostgreSQL 16/18、MySQL 5.7/8.0/8.4 转 PHP 时，一律省略自增字段的 `startingValue()`，包括空表、无同文件种子数据及无法从数据推导的历史起点。
- 普通 bigint 自增主键保持 `$table->id()->comment('品牌编号');`。
- 回编 SQL 按本文件显式 ID 的最大值加一规划起点，最低为 1。原起点发生变化时报告 `AUTO_INCREMENT_START_OMITTED`，校验返回 `semanticEqual: null`、`normalizedSemanticEqual: true` 及明确的原始/生成起点。其余结构与显式数据仍完整比较，PG 缺省 ID 的取值可能改变。
- SQL → SQL 的内部转换继续保留原起点。已有手写 SqlStudio PHP 的 `startingValue()` 仍可读取，SDK 将该方法标为兼容用途；新 PHP 不生成它。
- 归一化前仍检查原始起点的字段/序列范围，不能通过省略声明掩盖越界源定义。

## 验证

- `npm test`：474/474 通过，`artifacts/tests-0.8.1.log`。
- `npm run check`、`git diff --check` 通过。
- 实际业务 SQL 目录中 9 份根目录文件均成功生成 PHP，所有文件的 `startingValue()` 调用数为 0；品牌主键符合要求；全部源 SQL 哈希未变。测试输出位于工具的 `.test-output`，未覆盖业务迁移目录。重复开启保护预览跳过 9 份相同输出。
- 最终范围检查加入后再次验证上述 9 份输出，结果不变。证据：`artifacts/no-starting-value-0.8.1.json`。
- 外部 Chrome 页面显示 0.8.1；针对 `mall-2026-04-18-传播违法.sql` 实测预览与写入，成功输出 49 张表的 PHP，品牌 id 不含起点，界面显示“校验通过，自增起点已按模板重算”。
- 最终 Windows 包通过 CLI/MCP、PG 两版本、MySQL 三版本、跨库、文件/目录选择、独立 seeders 与起点省略的包内测试。证据：`artifacts/package-verification-0.8.1.json`。
- 未连接数据库、运行 PHP 迁移或调用外部 AI；原生文件选择对话框未自动化测试。

启动入口：根目录 `启动最新版.cmd`，指向 `dist/2026-09-24T16-28-28-986Z/Migration SQL Studio-win32-x64/`。

反向生成器版本已变化；旧输出目录可能触发基线保护。先用新输出目录预览，确需替换旧结果时由用户关闭预检测，程序按既有规则备份后重新生成。
