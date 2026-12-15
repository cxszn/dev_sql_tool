# dev-sql-tool 项目协作规约

## 工程职责

本仓库维护 Java 25、MySQL 8.4 的独立迁移工具。Maven 坐标为 `cn.cxszn:dev-sql-tool`，Java 包为 `dev.sqltool`，命令为 `dev_sql`。Java 首版为 `0.0.1`，发布和部署须获得项目负责人明确授权。

- 编写、评审或执行使用方的迁移时，先读 [dev-sql-tool 技能](.agents/skills/dev-sql-tool/SKILL.md)，再按任务读取相应参考。业务迁移和真实环境配置留在使用方工程。
- 修改工具本身时，先核对 `src/main/java/dev/sqltool/` 中的真实 API、调用点和对应测试。示例放在 `src/test/java/db/migration/demo/`，不得让测试迁移进入正式运行类路径。
- `Migration` 负责分派预览和执行。`Schema`、`Blueprint`、`Column`、`ForeignKey` 与 `Data` 构建语句。保持预览和执行共用声明，沿用标识符引用、值绑定、影响行数检查及导出路径限制。

## 接口与验证

- 参考 Hyperf 官方迁移语义，核对 MySQL 实际行为。布尔字段使用 `bool()`。与 Java 关键字冲突的其他现有字段类型使用 `charType()`、`enumType()`、`floatType()`、`doubleType()`。默认值使用 `defaultValue()`，可选参数用具名重载，共用完整方法的校验。
- 一行声明一个字段，单列索引优先链式声明，多列使用 `columns(...)`。每个新增方法补充简明中文 JavaDoc，说明影响调用的参数、限制或副作用。
- 变更 API、命令或导出格式时，同步受影响的 README、技能参考、示例和测试。优先执行相应的 Maven 测试，如 `mvn -Dtest=SchemaTest test`。运行 `mvn clean test` 可验证本仓库的离线测试集。数据库行为须在已获授权的隔离库中核实。
- 仅在需要更新本机依赖时执行 `.\dev_sql install` 或 `mvn clean install`。不在应用启动时运行迁移，不自行提交、推送或发布。
