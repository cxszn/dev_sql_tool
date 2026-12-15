# dev-sql-tool

**用 Java 优雅地设计 MySQL 表结构，让开发者和 AI 都能读懂数据模型。**

用 Java 链式调用替代手写建表和改表 SQL。**一行一个字段**，类型、默认值和业务注释写在一起。执行前预览 SQL，执行后按表导出 Markdown，把数据库的实际结构带进代码审查和 AI 辅助开发。

[下载 v0.0.1](https://github.com/cxszn/dev_sql_tool/releases/tag/v0.0.1) · [快速开始](#快速开始) · [芋道单体版实测](#芋道单体版接入实测) · [让 AI 读懂表结构](#让-ai-读懂表结构) · [使用 AI 技能](#使用-ai-技能) · [迁移示例](#迁移示例) · [命令参考](#命令参考) · [接入项目](#接入项目)

## 从业务规则到表结构

假设多个租户都要定义编码为 `temperature` 的指标。怎样让他们使用相同的编码，同时避免同一租户重复创建？

```java
schema.create("demo_metric_template", table -> {
    table.comment("指标模板");
    table.bigIncrements("id");
    table.unsignedBigInteger("tenant_id").comment("租户编号");
    table.string("code", 64).comment("指标编码");
    table.string("name", 100).comment("指标名称");
    table.tinyInteger("status").defaultValue(0).comment("0 启用，1 停用");
    table.string("remark").nullable().comment("备注");
    table.bool("deleted").defaultValue(false).comment("是否删除");
    table.datetimes();

    table.unique(columns("tenant_id", "code"), "uk_tenant_code");
    table.index(columns("tenant_id", "status"), "idx_tenant_status");
});
```

**关键在于 `unique` 这一行。** 唯一索引约束的是 `(tenant_id, code)` 这对值，所以两个租户可以各自使用 `temperature`。同一租户即使停用或逻辑删除了这条记录，原编码仍被占用，因为 `status` 和 `deleted` 都不在唯一索引里。

<details>
<summary>展开查看这段 Java 生成的 MySQL 建表语句</summary>

以下内容取自 `dev_sql preview`，已调整缩进和换行。

```sql
create table `demo_metric_template` (
    `id` bigint unsigned not null auto_increment primary key,
    `tenant_id` bigint unsigned not null comment '租户编号',
    `code` varchar(64) not null comment '指标编码',
    `name` varchar(100) not null comment '指标名称',
    `status` tinyint not null default 0 comment '0 启用，1 停用',
    `remark` varchar(255) null comment '备注',
    `deleted` tinyint(1) not null default false comment '是否删除',
    `created_at` datetime null,
    `updated_at` datetime null,
    unique index `uk_tenant_code` (`tenant_id`, `code`),
    index `idx_tenant_status` (`tenant_id`, `status`)
) engine = InnoDB default character set = utf8mb4 collate = utf8mb4_unicode_ci comment = '指标模板';
```

</details>

用 Java 写表，可以在 IDE 里补全方法、查看参数、跳转到定义。单列索引直接跟在字段末尾，例如 `table.string("email").unique()`。多列索引用 `columns(...)` 明确顺序，代码审查时就能看出约束作用于哪些字段。

## 让 AI 读懂表结构

一张表的定义可能分散在建表、加列和调整索引的多次迁移中。只读最初的建表脚本，容易漏掉后来的约束。让 AI 从头检索整库 SQL，又要花时间筛掉大量无关内容。

运行 `dev_sql schema`，工具会读取当前 MySQL 库的元数据，按表名前缀分目录，**一张表生成一份 Markdown**。上例会生成 `schema/demo/demo_metric_template.md`。文档保留列类型、默认值、可空性、注释、字符集、排序规则、索引列顺序、外键和 `CHECK` 约束。

下表摘自示例库导出的索引信息，仅保留判断唯一性需要的三列。

| 名称 | 约束类型 | 列（按顺序） |
| --- | --- | --- |
| `PRIMARY` | 主键 | `id` ASC |
| `idx_tenant_status` | 普通 | `tenant_id` ASC, `status` ASC |
| `uk_tenant_code` | 唯一 | `tenant_id` ASC, `code` ASC |

<details>
<summary>如何从表结构追踪到业务代码</summary>

| 想弄清的问题 | 优先查看 |
| --- | --- |
| 指标编码在哪个范围内唯一？ | 单表文档中的唯一索引和列顺序 |
| 哪次变更新增了单位字段？ | 对应的 [Java 改表迁移](src/test/java/db/migration/demo/V202612150001__AddMetricUnit.java) |
| 逻辑删除后，应用应该恢复旧记录还是允许新建？ | [数据迁移](src/test/java/db/migration/demo/V202612150002__UpdateMetricTemplate.java) 和业务代码中的创建、恢复逻辑 |

</details>

把单表文档交给 AI 代码助手时，可以直接问一个具体的设计问题。

> 请先读 `schema/demo/demo_metric_template.md`，再核对相关迁移和创建指标的代码。只按 `code` 查询会不会匹配多个租户？逻辑删除后重新创建相同编码会发生什么？请列出支持结论的索引和查询条件，并标明哪些规则还需要从业务代码确认。

工具本身无需接入 AI 服务，导出时不读取业务数据行。文档反映导出时所选数据库的状态，表结构变化后请重新生成。分享前请检查默认值和注释中是否含有敏感信息。

## 使用 AI 技能

仓库提供 [dev-sql-tool 技能](.agents/skills/dev-sql-tool/SKILL.md)。它引导助手先找目标表和迁移工程，再按需查阅[单表文档](.agents/skills/dev-sql-tool/references/schema.md)、[表定义](.agents/skills/dev-sql-tool/references/blueprint.md)、[数据变更](.agents/skills/dev-sql-tool/references/data.md)或[命令与验证](.agents/skills/dev-sql-tool/references/commands.md)。无需启动 MCP 服务。

从仓库根目录打开客户端。下面的调用示例可以直接用仓库里的测试迁移练习，不需要数据库。也可以[单独下载技能包](https://github.com/cxszn/dev_sql_tool/releases/download/v0.0.1/dev-sql-tool-0.0.1-skills.zip)，解压后按下方说明复制到业务项目。

| 客户端 | 项目入口 | 使用示例 |
| --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/build-skills) | `.agents/skills/dev-sql-tool/` | `$dev-sql-tool 只读审查 demo_metric_template 的唯一索引，解释删除后能否复用编码。` |
| [Claude Code](https://code.claude.com/docs/en/skills) | [Claude 技能入口](.claude/skills/dev-sql-tool/SKILL.md) | `/dev-sql-tool 阅读测试迁移，检查删除 demo_metric 会不会影响其他租户。` |
| [Agent Skills 兼容客户端](https://agentskills.io/client-implementation/adding-skills-support) | `.agents/skills/dev-sql-tool/` 或客户端指定的技能目录 | 在技能列表中选择 `dev-sql-tool`，要求它按表核对字段和约束。 |

**在自己的项目中使用**。把本仓库的 `.agents/skills/dev-sql-tool/` 整个目录复制到业务仓库的同一相对位置。使用 Claude Code 时再复制 `.claude/skills/dev-sql-tool/`，它引用同一份正文。只使用 Claude Code 的项目也可直接把完整的技能目录放到 `.claude/skills/dev-sql-tool/`。已有同名技能时请先比较内容，避免覆盖团队修改。

项目规则中只需标明迁移工程和数据库边界。例如「MySQL 迁移使用 dev-sql-tool，工作目录为 `yudao-database/`。只审查时不连库。」本仓库的 [AGENTS.md](AGENTS.md) 和 [CLAUDE.md](CLAUDE.md) 用于维护工具本身，业务项目保留自己的规则。

技能与 Maven 依赖分别接入。已有单表文档或迁移源码即可进行只读分析。只有显式授权目标库和具体操作，才应执行数据库变更。

## 快速开始

准备 **JDK 25** 和 **Maven 3.9**。生成迁移模板和运行单元测试都不需要数据库。要预览、执行迁移或导出结构，请准备一个可访问的 **MySQL 8.4** 实例。

### 1. 生成建表模板

以下示例使用 PowerShell。首次试用建议使用独立的克隆目录，正式业务迁移请放在[自己的项目](#接入项目)中。

```powershell
git clone --branch v0.0.1 --depth 1 https://github.com/cxszn/dev_sql_tool.git
cd dev_sql_tool
.\dev_sql help
.\dev_sql gen:migration create_demo_metric_template_table
```

在 `src/main/java/db/migration/` 下打开以 `__CreateDemoMetricTemplateTable.java` 结尾的文件。保留文件名、类名和 `down()`，用[开头的 Java 示例](#从业务规则到表结构)替换 `up()` 中的整段建表代码。

脚本会重新编译当前工程。若已将命令加入 PATH，可直接使用 `dev_sql`。

<details>
<summary>Linux 和 macOS 如何运行</summary>

在仓库根目录用 Maven 编译，再通过 Java 入口执行相同的子命令。新增或修改迁移类后重新编译。

```bash
mvn clean process-classes
java -cp 'target/classes:target/dependency/*' dev.sqltool.DatabaseTool help
java -cp 'target/classes:target/dependency/*' dev.sqltool.DatabaseTool gen:migration create_demo_metric_template_table
```

</details>

### 2. 预览目标库的变更

先准备空的练习库 `dev_sql_demo`，或将下方 URL 换成已有的空白测试库。工具通过环境变量连接 MySQL，不读取 Spring 配置。URL 格式为 `jdbc:mysql://主机:端口/库名`，不带凭证或查询参数。

```powershell
$env:DEV_SQL_URL = 'jdbc:mysql://127.0.0.1:3306/dev_sql_demo'
$env:DEV_SQL_USER = Read-Host '数据库用户名'
$env:DEV_SQL_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host '数据库密码' -AsSecureString)).Password

.\dev_sql status
.\dev_sql preview
```

`status` 中应出现状态为 `Pending` 的新迁移。`preview` 会连接目标库读取迁移历史，再渲染待执行的 SQL。检查输出中的库名、列定义和 `uk_tenant_code` 的字段顺序。

### 3. 执行并导出表结构

确认连接的是练习库后再执行。**`migrate` 会写入数据库，执行所有待处理版本。**

```powershell
.\dev_sql migrate
.\dev_sql validate
.\dev_sql schema
Get-Content .\schema\demo\demo_metric_template.md -Encoding utf8
Remove-Item Env:DEV_SQL_PASSWORD
```

现在可以在 Markdown 中核对真实的列定义和索引。再次执行迁移时，Flyway 会跳过已成功执行的版本。

## 迁移示例

假设现在要为指标增加单位。保留已执行的建表文件，运行 `dev_sql gen:migration add_unit_to_demo_metric_template_table` 生成新版本。将生成的占位语句替换为以下两段操作。

```java
@Override
public void up() {
    schema.table("demo_metric_template", table -> {
        table.string("unit", 32).nullable().comment("指标单位").after("name");
    });
}

@Override
public void down() {
    schema.table("demo_metric_template", table -> table.dropColumn("unit"));
}
```

项目采用 Flyway 的版本化迁移，文件名和类名使用双下划线分隔版本与说明，例如 `V202612150001__AddMetricUnit.java`。新版本号由本地日期和四位当日序号组成。合并分支时注意版本号冲突。

以下四个可编译示例展示同一张表的演变。它们位于测试目录，不会随命令行工具自动执行。

| 变更 | 示例 |
| --- | --- |
| 创建指标表，定义租户内唯一约束 | [CreateMetricTemplate](src/test/java/db/migration/demo/V202612140001__CreateMetricTemplate.java) |
| 向两个租户插入初始数据 | [SeedMetricTemplate](src/test/java/db/migration/demo/V202612140002__SeedMetricTemplate.java) |
| 增加单位和小数位数 | [AddMetricUnit](src/test/java/db/migration/demo/V202612150001__AddMetricUnit.java) |
| 更新、新增和逻辑删除指定租户的记录 | [UpdateMetricTemplate](src/test/java/db/migration/demo/V202612150002__UpdateMetricTemplate.java) |

<details>
<summary>常用写法速查</summary>

| 设计意图 | Java 写法 |
| --- | --- |
| 限定精度 | `table.decimal("amount", 12)` 默认保留 2 位小数，`table.decimal("quantity", 10, 0)` 显式指定 0 位 |
| 无符号数 | `table.unsignedInteger("views").defaultValue(0)` |
| 定长字符串、枚举、布尔值 | `charType("code", 8)`、`enumType("state", "draft", "published")`、`bool("visible")` |
| 单精度与双精度浮点数 | `table.floatType("temperature")`、`table.doubleType("distance")` |
| 区分大小写的编码 | `table.string("code", 64).charset("ascii").collation("ascii_bin")` |
| 由数据库填入当前时间 | `table.timestamp("published_at", 3).useCurrent()` |
| 复合主键 | `table.primary(columns("post_id", "tag_id"))` |
| 自动命名的联合索引 | `table.index(columns("tenant_id", "status"))` |

`datetimes()` 添加可空的 `created_at` 和 `updated_at`，不会自动填入当前时间。`softDeletes()` 创建可空的 `deleted_at` 时间列，数据操作中的 `softDelete()` 和 `restore()` 则使用 `deleted` 标记列。

更多 API 见 [Blueprint](src/main/java/dev/sqltool/Blueprint.java)、[Column](src/main/java/dev/sqltool/Column.java)、[ForeignKey](src/main/java/dev/sqltool/ForeignKey.java) 和 [Data](src/main/java/dev/sqltool/Data.java)。

</details>

<details>
<summary>MySQL 8.4 字段选择与外键行为</summary>

以下是可按需选用的字段写法。同一张表只选择一种自增主键，时间组合方法也不要重复声明同名列。

| 类型 | 方法与用途 |
| --- | --- |
| 自增主键 | `tinyIncrements`、`smallIncrements`、`mediumIncrements`、`increments`、`bigIncrements`，使用对应宽度的无符号整数 |
| 布尔标记 | `table.bool("active").defaultValue(true)` 映射到 `TINYINT(1)`，约定 0 为假、1 为真 |
| 近似数 | `floatType("temperature")` 使用 FLOAT，`doubleType("distance")` 使用 DOUBLE。精确金额优先选 `decimal` |
| 字符串与文本 | `charType` 用于定长编码，`string` 用于变长文本，`tinyText`、`text`、`mediumText`、`longText` 按字节容量递增 |
| 其他数据 | `binary` 映射到 BLOB，`json` 和 `jsonb` 均映射到 MySQL JSON。用 `uuid` 存放 36 个字符的 UUID 文本 |
| 年份和时间 | `year`、`date`、`time`、`dateTime`、`timestamp`。时间参数 `precision` 表示 0 至 6 位小数秒 |
| 时区与软删除 | `timeTz`、`dateTimeTz`、`timestampTz` 对应 TIME、DATETIME、TIMESTAMP。`timestampsTz()` 和 `nullableTimestamps()` 创建两个可空 TIMESTAMP 列，`softDeletesTz()` 创建可空 DATETIME 列。MySQL 不保留原时区偏移 |
| 网络地址 | `ipAddress` 和 `macAddress` 分别使用 VARCHAR(45) 和 VARCHAR(17)，格式由应用校验 |
| 空间对象 | `point`、`lineString`、`polygon`、`multiPoint`、`multiLineString`、`multiPolygon`、`geometry`、`geometryCollection`。可用 `point("position", 4326)` 限定空间参考系 |
| 多态关联 | `morphs("owner")` 创建 `owner_type`、`owner_id` 和同顺序的联合索引。编号来自关联对象，不自增。`nullableMorphs` 允许两列为空 |
| 登录记忆字段 | `rememberToken()` 只声明可空的 `remember_token VARCHAR(100)`，不生成令牌 |

新表建议使用不带位数的浮点类型。为兼容旧表，可用 `floatType("amount", 8, 2)` 或 `doubleType("amount", 8, 0)`，工具会保留指定的总位数和小数位数。只传总位数时默认保留 2 位小数。MySQL 8.4 对 `FLOAT(M,D)` 和 `DOUBLE(M,D)` 发出弃用警告。

假设父表 `users.id` 是无符号 BIGINT 主键，以下写法让用户删除后仍保留文章。

```java
table.unsignedBigInteger("user_id").nullable().comment("作者编号");
table.foreign("user_id").references("id").on("users").onDelete("set null");
```

`onDelete` 和 `onUpdate` 支持 `cascade`、`restrict`、`set null`、`no action`。级联删除会同时删除子记录，置空要求外键列可空。InnoDB 不执行 `set default` 的预期动作，工具在生成 SQL 前拒绝该选项。

</details>

## 命令参考

| 命令 | 用途 |
| --- | --- |
| `dev_sql help` | 查看命令帮助 |
| `dev_sql gen:migration 名称` | 按名称生成建表、改表或空白模板，可用 `--create=表名` 或 `--table=表名` 指定表 |
| `dev_sql status` | 查看目标库的迁移历史及待执行版本 |
| `dev_sql preview [版本]` | 渲染待执行的 SQL 和预期影响行数 |
| `dev_sql preview-down 版本` | 仅渲染指定版本的 `down()`，不执行回退 |
| `dev_sql migrate [版本]` | **写库**，按顺序执行至指定版本或最新版本 |
| `dev_sql baseline 版本` | **写库**，为已有数据库登记起始版本 |
| `dev_sql validate` | 检查 Flyway 历史与迁移的匹配情况 |
| `dev_sql schema` | 读取当前库表结构，写入 `schema/<表名前缀>/<表名>.md` |

> [!IMPORTANT]
> **已有数据库首次接入时，先核对实际结构和数据。** `baseline` 会将指定版本及此前的迁移视为已执行，不会补齐缺少的表或数据。MySQL 的建表和改表操作会隐式提交，建议将结构变更和数据变更分开。失败后先核实哪些操作已生效，再决定如何修正。

<details>
<summary>预览、数据变更与结构导出的边界</summary>

- 仅运行可信的迁移类。`preview` 和 `preview-down` 会调用 Java 方法。工具在渲染时不向迁移类传入数据库连接，但自定义代码仍可能执行文件、网络或其他操作。依赖 `hasTable()`、`hasColumn()`、`exists()` 的分支需在隔离库验证。
- 更新、删除和恢复必须提供条件，默认预期影响 1 行。批量操作可用 `expectRows(n)` 明确行数。迁移独立于业务应用，租户和业务键要在条件中显式指定。
- `.change()` 会替换列定义，需重申要保留的属性。已执行的迁移应通过新增版本修正。`validate` 不能代替结构比对，Java 迁移默认不校验类内容是否被改写。
- `schema` 覆盖同名文档，保留其他文件。表重命名或删除后，请检查过期文档。

</details>

## 接入项目

工具通过 jOOQ 构建 SQL，使用 Flyway 跟踪版本。可以把它放在独立的 Maven 迁移工程里，按需运行，无需随 Spring Boot 启动。

Java 首版 `0.0.1` 通过 [GitHub Releases](https://github.com/cxszn/dev_sql_tool/releases/tag/v0.0.1) 分发。请选择一种方式安装到本机 Maven 仓库。

- **从源码安装**。在不含练习迁移的工具源码目录中运行 `mvn clean install`，Windows 也可运行 `.\dev_sql install`。
- **从附件安装**。将主 JAR、源码 JAR 和 POM 下载到同一目录，在该目录运行以下命令。主 JAR 依赖 Flyway、jOOQ 和 MySQL 驱动，Maven 会根据 POM 解析运行时依赖。

```shell
mvn org.apache.maven.plugins:maven-install-plugin:3.1.4:install-file "-Dfile=dev-sql-tool-0.0.1.jar" "-DpomFile=dev-sql-tool-0.0.1.pom" "-Dsources=dev-sql-tool-0.0.1-sources.jar"
```

安装后在业务迁移工程的 `pom.xml` 中添加依赖。

```xml
<dependency>
    <groupId>cn.cxszn</groupId>
    <artifactId>dev-sql-tool</artifactId>
    <version>0.0.1</version>
</dependency>
```

使用 JDK 25 编译业务迁移，将编译结果和运行时依赖放在同一个类路径下。以下命令在业务迁移工程根目录运行。

```powershell
mvn clean compile org.apache.maven.plugins:maven-dependency-plugin:3.8.1:copy-dependencies "-DincludeScope=runtime"
java -cp "target/classes;target/dependency/*" dev.sqltool.DatabaseTool help
```

业务迁移类继承 `dev.sqltool.Migration`，放在 `src/main/java/db/migration/` 或其子包中。

## 芋道单体版接入实测

**亲测芋道单体版（ruoyi-vue-pro），已跑通建表、结构导出和 Mapper 读写。** 以 IoT 模块的设备标签表 `iot_device_tag` 为例，迁移由独立的 `yudao-database` 工程执行，实体和 Mapper 放在 `yudao-module-iot-biz`。启动 `yudao-server` 不会触发迁移。

```text
ruoyi-vue-pro/
├── yudao-server/
├── yudao-module-iot/
│   └── yudao-module-iot-biz/        # 设备标签实体和 Mapper
└── yudao-database/                   # 自建的独立 Maven 工程
    ├── pom.xml
    ├── dev_sql.cmd
    ├── src/main/java/db/migration/  # 版本化迁移
    └── schema/iot/                  # 导出的单表文档
```

先按[接入项目](#接入项目)将 `cn.cxszn:dev-sql-tool:0.0.1` 安装到本机 Maven 仓库。在芋道项目根目录创建 `yudao-database/`，将本仓库的 [dev_sql.cmd](dev_sql.cmd) 复制进去，并单独加载下面的 POM。无需修改芋道根 POM 的 `<modules>`，也无需给业务模块添加迁移依赖。

<details>
<summary>展开查看可直接使用的 yudao-database/pom.xml</summary>

```xml
<project xmlns="http://maven.apache.org/POM/4.0.0">
    <modelVersion>4.0.0</modelVersion>
    <groupId>cn.iocoder.boot</groupId>
    <artifactId>yudao-database</artifactId>
    <version>0.0.1</version>
    <properties>
        <maven.compiler.release>25</maven.compiler.release>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>
    <dependencies>
        <dependency>
            <groupId>cn.cxszn</groupId>
            <artifactId>dev-sql-tool</artifactId>
            <version>0.0.1</version>
        </dependency>
    </dependencies>
    <build>
        <plugins>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>3.14.0</version>
            </plugin>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-dependency-plugin</artifactId>
                <version>3.8.1</version>
                <executions>
                    <execution>
                        <phase>process-classes</phase>
                        <goals><goal>copy-dependencies</goal></goals>
                        <configuration><includeScope>runtime</includeScope></configuration>
                    </execution>
                </executions>
            </plugin>
        </plugins>
    </build>
</project>
```

</details>

### 为 IoT 模块创建设备标签表

在芋道项目根目录生成迁移文件。

```powershell
cd .\yudao-database
.\dev_sql gen:migration create_iot_device_tag_table
```

将生成的 `up()` 方法中的建表代码整体替换为下方示例，保留生成的类名和 `down()`。

```java
schema.create("iot_device_tag", table -> {
    table.comment("设备标签");
    table.id();
    table.tenant();
    table.string("code", 64).comment("租户内唯一的标签编码");
    table.string("name", 100).comment("标签名称");
    table.tinyInteger("status").defaultValue(0).comment("0 启用，1 停用");
    table.operatorBy();
    table.deleted();

    table.unique(columns("tenant_id", "code"), "uk_tenant_code");
});
```

**如何与芋道实体对齐？** `IotDeviceTagDO` 继承 `TenantBaseDO`，只需声明 `id`、`code`、`name` 和 `status`。其余字段由父类提供，迁移中用三个方法生成对应列。

| 迁移写法 | MySQL 列 | 实体字段 |
| --- | --- | --- |
| `table.tenant()` | `tenant_id` | `TenantBaseDO.tenantId` |
| `table.operatorBy()` | `creator`、`create_time`、`updater`、`update_time` | `BaseDO` 的创建人、创建时间、更新人和更新时间 |
| `table.deleted()` | `deleted`，类型为 `BIT(1)` | `BaseDO.deleted`，由 `@TableLogic` 标记 |

这里用 `operatorBy()` 替换模板的 `datetimes()`，避免多出 `created_at` 和 `updated_at`。逻辑删除使用 `deleted` 标记，因此无需再添加 `softDeletes()` 生成的 `deleted_at`。

<details>
<summary>展开查看 yudao-module-iot-biz 中的实体和 Mapper</summary>

在 `yudao-module-iot-biz/src/main/java/` 下按包名放置两个文件。

**IotDeviceTagDO.java**

```java
package cn.iocoder.yudao.module.iot.dal.dataobject.device;

import cn.iocoder.yudao.framework.tenant.core.db.TenantBaseDO;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.EqualsAndHashCode;

@Data
@EqualsAndHashCode(callSuper = true)
@TableName("iot_device_tag")
public class IotDeviceTagDO extends TenantBaseDO {
    @TableId
    private Long id;
    private String code;
    private String name;
    private Integer status;
}
```

**IotDeviceTagMapper.java**

```java
package cn.iocoder.yudao.module.iot.dal.mysql.device;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import cn.iocoder.yudao.module.iot.dal.dataobject.device.IotDeviceTagDO;
import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface IotDeviceTagMapper extends BaseMapperX<IotDeviceTagDO> {
}
```

</details>

### 运行并核对

在 `yudao-database/` 中按[连接示例](#2-预览目标库的变更)指定空白测试库。先用 `status` 和 `preview` 确认只有预期的设备标签迁移，再执行以下命令。已有业务库首次接入前，先核对[起始版本](#命令参考)。

```powershell
.\dev_sql migrate
.\dev_sql validate
.\dev_sql schema
Get-Content .\schema\iot\iot_device_tag.md -Encoding utf8
```

在 JDK 25、MySQL 8.4.11 和 MyBatis-Plus 3.5.18.1 环境中，使用芋道的 `BaseMapperX`、`TenantDatabaseInterceptor` 和 `DefaultDBFieldHandler` 验证了以下行为。

- 两个租户都能创建编码为 `vip` 的标签，创建和更新时间均已填入。
- 租户 A 按主键查询租户 B 的标签返回空，尝试删除影响 0 行。
- 租户 A 删除自己的标签后，库中该行的 `deleted` 变为 1，租户 B 的同名标签仍可查询。

租户过滤和审计填充由芋道运行时提供。单独测试 Mapper 时，如果插入报错 `Column 'create_time' cannot be null`，先检查是否注册了 `DefaultDBFieldHandler`。本次实测使用隔离库，覆盖独立迁移工程和 Mapper 层，未启动完整服务或调用管理端接口。

## 参与贡献

欢迎通过 [Issues](https://github.com/cxszn/dev_sql_tool/issues) 提交问题或改进建议。报告 SQL 生成问题时，请附上最小 Java 示例、预期 SQL 和实际输出，移除连接信息和敏感数据。提交代码前可运行 `mvn clean test`，单元测试无需连接数据库。
