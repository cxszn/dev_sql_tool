# 0.8.0 独立 seeders、AI 大文本与 id() 写法验收

日期：2026-09-25。本次为本地版本，未提交或发布 GitHub 新版本。

## 修复内容

- SQL 结构和 INSERT 分文件时，批次先建立已选结构目录，再逐文件转换。`xxx-seeders.sql` 优先引用同目录、同批已选的 `xxx.sql`；否则只接受无歧义结构。
- 生成的独立 seed PHP 使用 `Schema::seed` 参考声明，回编只输出数据操作，不重复建表或重置序列。
- 数据文件记录结构依赖及哈希；缺少、改变、取消选择或提交期修改依赖均阻断，不能通过历史清单扩大读取范围。
- AI 大文件按完整结构语句分块，INSERT 和 PHP data() 原样保留；每块最多 16 KiB，超时默认 120 秒，可设置 30～300 秒。块与整篇均复核，失败不发布部分文件。
- 普通 bigint 自增 id 与四份内置模板采用 `id()`；省略默认或本文件 data() 可推导的起点，参考声明也不写起点。原始非默认起点无法推导时继续保留，不改变整数宽度及显式 unsigned。
- 已对照用户提供的 Hyperf 迁移说明采用简洁写法；仍使用 SqlStudio 命名空间。

## 实际文件验证

读取 `W:/Project/cxszn_xyyx/cxszn_xyyx_service/sql/postgresql` 中 9 份根目录 SQL，在工具自身 `.test-output` 中生成 9 份 PHP；未覆盖业务项目的输出目录，所有源 SQL 哈希保持不变。

`mall-2026-09-24-000100-seeders.sql`：

- 正确引用 `mall-2026-09-24-000100.sql`，即使同批旧 mall SQL 存在不同结构，也不误用。
- 保留 1,867 行数据，引用 9 张表；实际创建表、列、序列、索引、外键计数均为 0。
- 回编 SQL 经 PG16 解析，含 1,867 个 INSERT，无建表、删表或序列调整。
- 参考 PHP 使用 9 个 `id()`，无冗余 `startingValue`。
- 写入后开启 guard 再预检，9 份均未变化并跳过。

实际大文件配合本地回显模拟器验证：seed PHP 仅请求 1 个结构块；约 2 MB 的 ruoyi PHP 仅请求 5 个结构块，每块不超过 16 KiB，1,949,712 字节的 data() 原样保留。纯数据 SQL 为 0 次 AI 请求，文件逐字节相同。没有将真实业务数据发往外部 AI。

证据：`artifacts/split-seed-e2e-0.8.0.json`。

## 自动化与客户端

- `npm test`：464/464 通过，见 `artifacts/tests-0.8.0.log`。
- `npm run check`、`git diff --check` 通过。
- 包内 CLI/MCP、PG16/18、MySQL 三版本、跨库、独立 seeders 和 id 模板检查通过，见 `artifacts/package-verification-0.8.0.json`。
- 包内 CLI 对大于 512 KiB 的合成 seed PHP 进行 AI 分块，数据未送入模拟接口，见 `artifacts/package-ai-verification-0.8.0.json`。
- 外部 Chrome 实测：显示 0.8.0；29 秒超时被校验拦截；120 秒设置下配套结构+650 行种子转换成功，界面显示“只写入数据，结构参考”，约 682 KiB 数据本地保留；预览→生成复用缓存。纯 INSERT SQL 显示“原文已保留，无需 AI 请求”，不计入 AI 整理文件数。
- 原生 Electron 文件选择对话框未自动化操作，真实付费模型与数据库均未调用。

最终启动器指向 `dist/2026-09-24T16-01-07-615Z/Migration SQL Studio-win32-x64/`。

## 升级时的文件保护

反向生成器已更新为 0.8.0。原输出目录可能因编译器版本或模板样式变化触发旧基线保护；建议先用新输出目录预览。确需替换旧输出时，由使用者明确选择关闭预检测，程序会备份后重新生成，不自动覆盖或删除旧数据。
