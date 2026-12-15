# dev-sql-tool

Java 25 的 MySQL 8.4 迁移工具。通过 Flyway 记录版本，使用 jOOQ 构建变更。适合把每个项目的数据库迁移放在独立 Maven 工程，业务应用无需引入依赖或在启动时修改数据库。

## 本地开发 0.0.1

初始开发版本统一为 `0.0.1`。在项目负责人明确确认发布前，保持该版本号，只进行本地构建、安装和验证，不发布到远程仓库或部署上线。

在本目录运行 `dev_sql install` 或 `mvn clean install`，编译并运行离线测试，更新当前用户 Maven 本地仓库中的 `dev.sqltool:dev-sql-tool:0.0.1` 和源码包。修改工具后需重新安装同版本，再刷新使用方的 Maven 依赖。运行 `dev_sql help` 不需要数据库凭证。

在使用该工具的项目中，给独立迁移工程的 POM 添加固定版本依赖。

```xml
<dependency>
    <groupId>dev.sqltool</groupId>
    <artifactId>dev-sql-tool</artifactId>
    <version>0.0.1</version>
</dependency>
```

使用 JDK 25，把编译后的业务迁移和工具的运行时依赖放进同一个类路径。入口为 `dev.sqltool.DatabaseTool`。以下 PowerShell 命令可在业务项目的独立迁移目录执行，需 Maven 在 PATH 上。

```powershell
mvn clean compile org.apache.maven.plugins:maven-dependency-plugin:3.8.1:copy-dependencies "-DincludeScope=runtime"
java -cp "target/classes;target/dependency/*" dev.sqltool.DatabaseTool help
```

工具仓库仅包含通用实现和虚构测试样例。业务迁移和表结构文档由业务项目管理，凭证不入库。

## 生成 Java 迁移模板

在业务项目的独立迁移目录执行以下命令，每条都会新建一个文件。无需数据库连接。

```powershell
dev_sql gen:migration create_demo_posts_table
dev_sql gen:migration add_rank_to_demo_posts_table
dev_sql gen:migration seed_demo_posts
```

- 建表模板生成 `schema.create`、`bigIncrements("id")`、`datetimes()`，以及反向的 `schema.dropIfExists`。
- 改表模板生成两个 `schema.table`。也可用 `--create=demo_posts` 或 `--table=demo_posts` 显式指定目标表。
- 空白模板适合数据迁移。改表和空白模板的占位语句会主动报错，请按实际变更填写后再执行。

生成位置为 `src/main/java/db/migration/`，版本采用本地日期加四位序号，包含子包中已存在的当日版本。合并分支时检查全局版本号有无冲突。正式迁移由 Flyway 依次调用 `up()`。`preview-down 版本` 仅渲染指定类的 `down()`，不会执行反向 SQL 或更改历史。需要修正已发布的变更时，请使用更高版本。

## 连接和执行

要求 JDK 25、Maven 3.9 和 MySQL 8.4。Windows 入口依次查找 `MAVEN_HOME`、PATH、IDEA 安装目录中的 Maven。未传参数只显示帮助。每次执行会重新编译本模块，避免运行已经删除的迁移类。

在包含 `dev_sql.cmd` 的目录执行。PowerShell 已能解析 `dev_sql` 时可直接使用下列命令，否则用 `.\dev_sql` 调用本目录的入口。连接信息只设置在当前进程中，密码从交互提示输入。请按实际环境替换主机和库名。工具不会读取 Spring 配置，URL 仅接受 `jdbc:mysql://主机:端口/库名`，不接受内嵌凭证或其他参数。

```powershell
dev_sql help
$env:DEV_SQL_URL = 'jdbc:mysql://127.0.0.1:3306/your_database'
$env:DEV_SQL_USER = Read-Host '数据库用户名'
$env:DEV_SQL_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host '数据库密码' -AsSecureString)).Password
dev_sql status
dev_sql preview
```

| 命令 | 效果 |
| --- | --- |
| `status` | 查看当前库的版本历史和待执行项 |
| `preview-down 版本` | 查看指定版本的反向 SQL，不执行回退 |
| `preview [版本]` | 读取迁移历史，离线渲染待执行 SQL 和预期行数，不向声明代码提供数据库连接 |
| `migrate [版本]` | 写库。按版本顺序执行，指定版本时包含该版本。目标版本必须存在 |
| `baseline 版本` | 写库。仅在已有库首次接入，且历史结构及数据已核对时登记起始版本 |
| `validate` | 检查 Flyway 记录与可用迁移是否匹配。不能检查完整表结构，Java 迁移默认也不比较类内容 |
| `schema` | 只查当前库的元数据，输出 `schema/<表名前缀>/<表名>.md`。覆盖同名文档，保留其他文件，不导出业务行 |

先检查主机、库名和 `Pending` 列表。首次接入非空库时，`baseline` 会把指定版本及以前的迁移都视为已执行，不会补齐缺少的表和数据。空库需要完整的初始化来源。确认目标、变更和执行权限后再写库。

```powershell
dev_sql migrate
dev_sql validate
dev_sql status
dev_sql schema
Remove-Item Env:DEV_SQL_PASSWORD
```

退出码为 0 才表示命令成功。仍需核对真实表结构、数据范围和业务入口。预览会展示迁移中的字面值，禁止在源码中填入凭证。只执行可信 Java 类，`preview` 和 `preview-down` 会分别调用 `up()` 和 `down()`，不能拦截自写的文件、网络或数据库操作。依赖 `hasTable`、`hasColumn` 或 `exists` 的动态分支无法静态预览，须在隔离库验证。

## 维护迁移

- 每个版本一个公开 Java 类，放在 `src/main/java/db/migration/` 或其业务子包。类名为 `VyyyyMMdd序号__英文说明`，版本号全局唯一且递增。执行过的版本保留原样，修正通过更高版本交付。
- 建表、改表和数据变更分开。MySQL 结构变更会隐式提交，后续失败不能依赖事务撤销已执行的 DDL。使用 `.change()` 必须完整重申列属性。修改特殊字符集或排序规则的列前，确认工具能表达原有属性。
- `insert` 支持单行和多行。更新、逻辑删除、恢复和物理删除必须带条件，默认预期匹配 1 行，批量操作显式调用 `expectRows(n)`。迁移绕过业务应用的租户和权限拦截器，必须显式限制租户及业务键。逻辑删除和恢复会检查原删除状态。
- 执行失败后先检查失败版本、实际数据及是否已部分生效。历史中有失败记录时，应在核实现场后再处理 Flyway 历史，不要盲目重试或直接删除记录。
- 导出文档仅反映所选库当时的状态，包含列默认值与注释，分享前检查敏感内容。不要在生成目录存放手写说明。表重命名或删除后，旧文档需确认后清理。

## 写一个迁移

在生成的类中填写业务字段。下面的类名和版本号仅作演示。

```java
package db.migration;

import dev.sqltool.Migration;

public class V202612150001__CreateDemoPostsTable extends Migration {
    /** 创建示例文章表。 */
    @Override
    public void up() {
        schema.create("demo_posts", table -> {
            table.bigIncrements("id");
            table.unsignedBigInteger("author_id").comment("作者编号").index();
            table.string("slug", 100).comment("文章标识").unique();
            table.longText("content").nullable().comment("正文");
            table.unsignedInteger("views").defaultValue(0).comment("阅读次数");
            table.datetimes();
            table.index(columns("author_id", "created_at"), "idx_author_created");
        });
    }

    /** 提供反向 SQL 预览。 */
    @Override
    public void down() {
        schema.dropIfExists("demo_posts");
    }
}
```

`datetimes()` 生成可空的 `created_at`、`updated_at` 两列，`timestamps()` 使用同名的 TIMESTAMP 列。两者都不会自动填入当前时间。需要当前时间默认值时，写 `table.timestamp("published_at", 3).useCurrent()`。

## 省略可选参数

在迁移中直接使用重载。两种定点数声明共用精度校验，`precision` 表示总位数，`scale` 表示小数位数。

```java
table.decimal("price");                     // DECIMAL(8, 2)
table.decimal("amount", 12);                // DECIMAL(12, 2)
table.decimal("quantity", 10, 0);           // DECIMAL(10, 0)
table.unsignedDecimal("balance");           // DECIMAL(8, 2) UNSIGNED
table.unsignedDecimal("credit", 12);        // DECIMAL(12, 2) UNSIGNED
table.unsignedDecimal("rate", 9, 4);        // DECIMAL(9, 4) UNSIGNED
```

省略小数位数时固定为 2，显式传入 0 表示不保留小数。总位数范围为 1 至 65，小数位数范围为 0 至 30，且不能超过总位数。需要一位整数时使用 `decimal("n", 1, 0)`。

普通整数列的可选参数依次为 `autoIncrement`、`unsigned`，均默认关闭。无符号整数列可省略 `autoIncrement`。例如 `integer("count", false, true)` 等价于 `unsignedInteger("count")`。`charColumn("code")` 默认长度为 255。`table.fullText(columns("title", "body"))` 自动生成索引名称。

## 语法与兼容

[Hyperf 官方建表模板](https://github.com/hyperf/database/blob/0d22588181cd58fee49cb7dcf7a4eab6655f0d79/src/Migrations/stubs/create.stub) 和 [列修饰符](https://github.com/hyperf/database/blob/0d22588181cd58fee49cb7dcf7a4eab6655f0d79/src/Schema/ColumnDefinition.php) 以 `hyperf/database v3.2.5` 为参照。这里实现常用的 MySQL 写法，并沿用 Flyway 的版本管理。

| 场景 | Java 用法 |
| --- | --- |
| Java 保留字 | `defaultValue(0)`、`booleanColumn("visible")`、`charColumn("code", 8)`、`enumColumn("state", "draft", "published")` |
| 无符号整数 | `unsignedInteger("views")` 或 `integer("views").unsigned()` |
| 列级索引 | `.index()`、`.unique("uk_slug")`、`.primary()`、`.fullText()` |
| 复合主键、唯一约束 | `table.primary(columns("post_id", "tag_id"))`、`table.unique(columns("tenant_id", "code"), "uk_tenant_code")` |
| 自动命名联合索引 | `table.index(columns("tenant_id", "status"))`、`table.unique(columns("tenant_id", "code"))` |
| 批量删除列 | 在 `schema.table` 中使用 `table.dropColumn(columns("nickname", "remark"))` |
| 字符集与排序规则 | `table.string("code", 64).charset("ascii").collation("ascii_bin")` |
| 调整列顺序 | 在 `schema.table` 内用 `.first()` 或 `.after("name")` |
| 删除时间列 | `table.softDeletes()` 生成可空的 `deleted_at`，`table.dropSoftDeletes()` 移除该列 |

单字段索引优先在字段末尾写 `.index()` 或 `.unique()`。多字段用 `Migration` 提供的 `columns(...)` 按顺序列出字段，迁移类无需导入 `java.util.List`。普通索引和唯一索引的名称可放在最后，省略时按表名、列名和类型生成，超过 MySQL 的 64 字符限制时需显式缩短。

原有 `List.of(...)` 写法继续可用。`table.index("idx_code", "code")` 和 `table.unique("uk_code", "code")` 的第一个字符串仍是索引名。

[测试示例](src/test/java/db/migration/demo) 覆盖建表、初始化、改表和数据变更。执行 `mvn clean test` 运行离线测试。测试代码不进入正式运行包。

- `data.table(...).softDelete()` 和 `.restore()` 操作已有的 `deleted` 标记，不会自动修改 `softDeletes()` 创建的时间列。
- 只预览继承 `dev.sqltool.Migration` 的版本类。不要把回调、第三方 Java 迁移或任意 SQL 文件放进迁移目录。
