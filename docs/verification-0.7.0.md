# 0.7.0 多格式与 AI 验收

日期：2026-09-24。本次为本地构建，GitHub 尚未发布 0.7.0。

## 已完成

- 左右独立选择 PHP / PostgreSQL 16、18 / MySQL 5.7、8.0、8.4；箭头交换两侧格式、版本与目录。
- 支持目录、单文件、多文件，旧 PostgreSQL 基线和旧 CLI/MCP 入口兼容。
- MySQL 双向转换以及同库跨版本、跨库 SQL 转换；跨库只报告目标语法验证与差异提示，不宣称完全等价。
- 可选 AI 输出整理：标准 Chat Completions 请求，配置端点、模型、API Key、规范；默认关闭，Key 不持久化。
- AI 结果通过本地 token/编译一致性复核后才参与哈希和文件发布；模型改动结构/数据时整批拒写。

## 自动化与包内证据

- `npm test`：358/358 通过，见 `artifacts/tests-0.7.0.log`。
- `npm run check` 与 `git diff --check` 通过。
- `npm audit --omit=dev`：本次报告未发现已知漏洞，见 `artifacts/dependency-audit-0.7.0.json`。
- Windows x64 便携包内 CLI/MCP、PG16/18、MySQL 三版本往返、跨库与文件/目录入口检查通过，见 `artifacts/package-verification-0.7.0.json`。
- 包内 AI CLI 使用本机 HTTP 模拟服务验证请求、排版结果复核和凭据不回显，见 `artifacts/package-ai-verification-0.7.0.json`。
- 最终包：`dist/2026-09-24T14-04-12-969Z/Migration SQL Studio-win32-x64/`，由 `启动最新版.cmd` 指向。

## 外部 Chrome 交互实测

仅使用当前外部 Chrome，实际页面标题为 Migration SQL Studio，显示 VERSION 0.7.0。使用本项目 `.test-output/formats-ai-ui-0.7` 内合成数据：

1. PHP 文件夹→MySQL 5.7：两文件预览并生成成功。
2. 箭头交换为 MySQL 5.7→PHP：路径和格式交换、旧预览清空，新输出目录预览两文件往返通过。
3. MySQL 8.4→PostgreSQL 18：两文件预览并生成，显示跨库语法通过和差异提示。
4. PostgreSQL 18→MySQL 8.4：目录预览通过，界面未误报完全等价。
5. 单文件启用 AI：本机模拟模型只改尾部空白，复核通过并生成；预览和生成复用缓存。
6. 模拟模型改表名：返回 AI_SEMANTIC_CHANGE，输出目录无生成文件。
7. 关闭 AI 后选择两个 SQL 文件→MySQL 8.0：预览通过，模拟接口请求数未增加。
8. API Key 控件为 password；开启 AI 时显示内容发送说明，关闭时不携带 AI 配置。

截图采集发生超时，未将交互证据等同于完整视觉验收。Electron 原生文件夹/文件选择对话框未自动化操作。

## 验证边界与来源

未调用真实付费 AI 服务；用户尚未在软件中提供真实模型配置。未连接或导入 PostgreSQL/MySQL，Docker 服务当时未运行。程序的解析器、往返比较和本地复核不能替代目标数据库实际导入验证。

通过外部 Chrome 阅读了 [MySQL 8.4 CREATE TABLE](https://dev.mysql.com/doc/refman/8.4/en/create-table.html) 与 [系统变量说明](https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html#sysvar_explicit_defaults_for_timestamp)。5.7 旧手册链接实际重定向较新版本，未将它当成 5.7 证据；5.7 TIMESTAMP 采用明确声明的保守门禁。OpenAI 文档页面本次连接关闭，接口契约通过本机模拟 Chat Completions 请求验证，未声称已联通真实服务。
