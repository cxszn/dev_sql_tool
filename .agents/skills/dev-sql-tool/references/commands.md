# 命令与验证

## 选择入口

在目标迁移工程根目录执行，先核对所在路径和项目 POM。Windows 优先使用仓库自己的 `.\dev_sql.cmd`，确认 `dev_sql` 指向目标入口时也可直接使用。仓库脚本会执行 Maven 的 `clean process-classes`，即使查询帮助也会重建本地 `target/`。严格只读审查时直接读文件。

工具使用 JDK 25、Maven 3.9 和 MySQL 8.4，依赖为 `cn.cxszn:dev-sql-tool:0.0.1`。Java 入口是 `dev.sqltool.DatabaseTool`。若业务项目只有 Maven 依赖，优先用其已有命令。没有脚本时，可在允许编译的独立迁移工程中运行以下命令。Windows 把类路径内的 `:` 换成 `;`。

```bash
mvn clean compile org.apache.maven.plugins:maven-dependency-plugin:3.8.1:copy-dependencies "-DincludeScope=runtime"
java -cp "target/classes:target/dependency/*" dev.sqltool.DatabaseTool help
```

修改迁移后重新编译。缺少本地依赖时先核对当前版本与工具来源，不能自行发布制品、变更项目版本或假定已发布至远程仓库。

## 生成文件，不连接数据库

```powershell
.\dev_sql gen:migration create_demo_metrics_table
.\dev_sql gen:migration add_unit_to_demo_metrics_table --table=demo_metrics
.\dev_sql gen:migration seed_demo_metrics
```

按任务选一条。名称可用英文蛇形或驼峰。支持 `--create=表名` 或 `--table=表名`，二者互斥。空白和改表模板含占位异常。核对生成目录、表名、类名、版本号，保持已执行迁移不变。

## 连接目标库

须有明确的环境和操作授权。通过 `DEV_SQL_URL`、`DEV_SQL_USER`、`DEV_SQL_PASSWORD` 提供连接，URL 形如 `jdbc:mysql://主机:端口/库名`，不接受内嵌凭证或查询参数。工具不读取 Spring 数据源。检查凭证是否存在即可，禁止输出密码或完整环境变量列表。

| 子命令 | 行为与检查 |
| --- | --- |
| `status` | 读取历史，核对实际版本、Pending 清单、失败项与目标库 |
| `preview [版本]` | 先查历史，再调用待执行类的 `up()` 渲染 SQL。检查所有涉及的表、条件、索引顺序及期望行数 |
| `preview-down 版本` | 只渲染单个版本的 `down()`，不会回退数据库或修改迁移历史 |
| `validate` | 核对历史与可用迁移。Java 迁移默认无内容校验和，不能据此断言实际表结构一致 |
| `schema` | 读取当前库元数据，覆盖本地同名表结构文档。确认目标库和输出位置后运行 |
| `migrate [版本]` | **写库**。执行至指定版本，省略时执行所有待处理版本。必须先核对完整范围，不能把指定上限当作只执行单个版本 |
| `baseline 版本` | **写库**。仅限已核实的存量库起点。指定版本及以下视为已执行，不会补表或补数据 |

预览的构建器不带数据库连接。依赖 `hasTable()`、`hasColumn()` 或 `exists()` 的动态逻辑不能静态预览。不能通过直接执行迁移来绕过预览失败。需要真实验证时使用获准的隔离库。

## 结束与失败

- 仅写代码时优先编译指定迁移工程或运行相关离线测试，检查版本唯一、字段约束、影响范围和反向操作，交付时说明尚未落库。
- 写库前确认目标环境、版本范围、数据影响和恢复办法在授权范围内。失败时停止后续写入，检查实际生效的 DDL、数据和失败版本。禁止假定整批都已回滚。
- 成功后核对 `status`、目标列、索引或数据结果。若用户要求业务流程验收，须另外从相应业务入口验证。
