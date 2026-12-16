# dev-sql-tool 数据库迁移字段手册

适用版本为 `cn.cxszn:dev-sql-tool:0.0.1`，目标数据库为 MySQL 8.4 / InnoDB。按业务用途选字段，或直接搜索方法名、SQL 类型名。示例在 Java 迁移类中使用，`table` 是 `schema.create` 或 `schema.table` 回调里的 `Blueprint`。

| 你要设计什么 | 查看 |
| --- | --- |
| 一张可以直接照着写的表 | [完整迁移示例](#完整迁移示例) |
| 自增 ID、计数、排序和状态码 | [自增主键](#自增主键) · [整数与范围](#整数与范围) |
| 余额、费用、温度和距离 | [定点数与浮点数](#定点数与浮点数) |
| 定长编码、短文本和长正文 | [字符与文本](#字符与文本) |
| 日期、时间、时间戳和小数秒 | [日期与时间](#日期与时间) |
| 布尔值、枚举、JSON、二进制和 UUID | [布尔与其他数据类型](#布尔与其他数据类型) |
| IP、MAC、坐标、路线和区域 | [网络地址](#网络地址) · [空间字段](#空间字段) |
| 多态关联、记住登录和删除时间 | [组合字段与软删除](#组合字段与软删除) |
| 租户、排序、审计和删除标记 | [芋道公共字段](#芋道公共字段) |
| 默认值、可空性、字符集和列位置 | [字段修饰符](#字段修饰符) |
| 唯一性、查询索引、表间约束 | [主键与索引](#主键与索引) · [外键与参照动作](#外键与参照动作) |
| 改列、改名、移除字段或索引 | [增量改表](#增量改表) |

**从 Hyperf 迁移写法时**，使用 `bool`、`charType`、`enumType`、`floatType`、`doubleType` 和 `defaultValue` 分别对应 PHP 的 `boolean`、`char`、`enum`、`float`、`double` 和 `default`。多列组合使用 `columns("列名一", "列名二")`。Java 方法名区分大小写。

## 完整迁移示例

文件名与公开类名一致，版本号和说明之间使用两个下划线。下例演示每个租户为每个用户维护一条余额记录。示例版本号仅作说明，实际开发时使用 `dev_sql gen:migration create_user_balance_table` 生成新版本。

```java
package db.migration;

import dev.sqltool.Migration;

public class V202612160001__CreateUserBalanceTable extends Migration {
    /** 以租户和用户的组合作为余额记录的唯一业务键。 */
    @Override
    public void up() {
        schema.create("user_balance", table -> {
            table.comment("用户余额");
            table.id();
            table.tenant();
            table.unsignedBigInteger("user_id").comment("用户编号");
            table.decimal("amount", 12, 2).defaultValue(0).comment("余额，单位元");
            table.bool("frozen").defaultValue(false).comment("是否冻结");
            table.string("remark", 255).nullable().comment("备注");
            table.operatorBy();
            table.deleted();

            table.unique(columns("tenant_id", "user_id"), "uk_tenant_user");
        });
    }

    /** 仅供反向预览。直接执行所生成的删表语句会丢失余额数据。 */
    @Override
    public void down() {
        schema.dropIfExists("user_balance");
    }
}
```

普通字段默认 `NOT NULL`，允许为空时追加 `.nullable()`。建表默认使用 `utf8mb4` 和 `utf8mb4_unicode_ci`。示例中的唯一键不包含 `deleted`，逻辑删除后原记录仍占用这个租户和用户的组合。

**下面各节是独立的写法示例。** 同一张表只选一种主键。会生成同名列的组合方法也只选一组。标为改表的语句放在 `schema.table(...)` 中。

## 自增主键

下列写法都生成无符号、自增、非空主键。按预计编号上限选择类型，删除记录不会自动释放编号。

| Java 写法 | MySQL 类型 | 最大值 | 特点 |
| --- | --- | ---: | --- |
| `table.id()` | `BIGINT UNSIGNED` | 18,446,744,073,709,551,615 | 列名为 `id`，自带“编号”注释 |
| `table.id("balance_id")` | `BIGINT UNSIGNED` | 18,446,744,073,709,551,615 | 自定义列名，可追加注释 |
| `table.bigIncrements("id")` | `BIGINT UNSIGNED` | 18,446,744,073,709,551,615 | 生成器的默认主键写法 |
| `table.increments("id")` | `INT UNSIGNED` | 4,294,967,295 | 4 字节整数主键 |
| `table.mediumIncrements("id")` | `MEDIUMINT UNSIGNED` | 16,777,215 | 3 字节整数主键 |
| `table.smallIncrements("id")` | `SMALLINT UNSIGNED` | 65,535 | 2 字节整数主键 |
| `table.tinyIncrements("id")` | `TINYINT UNSIGNED` | 255 | 仅适合上限明确的小表 |

```java
// 自增主键可直接覆盖注释。
table.id().comment("余额记录编号");
```

## 整数与范围

如果一个字段要记录负数，例如库存调整量，选有符号整数。只记录非负数量时可选无符号整数。外键列应与父表对应列的类型和符号一致。

| MySQL 类型 | 有符号写法 | 有符号范围 | 无符号写法 | 无符号范围 |
| --- | --- | --- | --- | --- |
| `TINYINT` | `table.tinyInteger("level")` | -128 至 127 | `table.unsignedTinyInteger("priority")` | 0 至 255 |
| `SMALLINT` | `table.smallInteger("offset_min")` | -32,768 至 32,767 | `table.unsignedSmallInteger("rank")` | 0 至 65,535 |
| `MEDIUMINT` | `table.mediumInteger("delta")` | -8,388,608 至 8,388,607 | `table.unsignedMediumInteger("votes")` | 0 至 16,777,215 |
| `INT` | `table.integer("quantity")` | -2,147,483,648 至 2,147,483,647 | `table.unsignedInteger("views")` | 0 至 4,294,967,295 |
| `BIGINT` | `table.bigInteger("balance_fen")` | -9,223,372,036,854,775,808 至 9,223,372,036,854,775,807 | `table.unsignedBigInteger("user_id")` | 0 至 18,446,744,073,709,551,615 |

五种普通整数方法都支持 `(name)`、`(name, autoIncrement)` 和 `(name, autoIncrement, unsigned)`。两个布尔参数默认均为 `false`。无符号方法支持 `(name)` 和 `(name, autoIncrement)`。新增整数列开启自增时工具也会声明主键。

```java
table.integer("delta").defaultValue(0).comment("库存增减量");
table.unsignedInteger("views").defaultValue(0).comment("阅读次数");
table.integer("votes", false, true).comment("票数"); // INT UNSIGNED，不自增
table.bigInteger("parent_id").unsigned().nullable().comment("上级编号");
```

Java 的 `int` 无法覆盖 `INT UNSIGNED` 的全部范围。需要完整范围时使用 `long`，超出 `long` 上限的无符号 BIGINT 值需使用 `BigInteger` 等合适的类型。

## 定点数与浮点数

`precision` 表示总位数，`scale` 表示小数位数。金额需要精确计算时优先选 `decimal`。温度、距离等容许舍入误差的测量值可选浮点数。

| Java 写法 | 生成类型 | 范围与特点 |
| --- | --- | --- |
| `table.decimal("amount")` | `DECIMAL(8,2)` | -999,999.99 至 999,999.99 |
| `table.decimal("amount", 12)` | `DECIMAL(12,2)` | 只指定总位数时保留 2 位小数 |
| `table.decimal("quantity", 10, 0)` | `DECIMAL(10,0)` | 显式传 0，保留 0 位小数 |
| `table.unsignedDecimal("credit")` | `DECIMAL(8,2) UNSIGNED` | 0 至 999,999.99，重载规则与 `decimal` 相同 |
| `table.floatType("temperature")` | `FLOAT` | 单精度近似数，默认不指定总位数 |
| `table.doubleType("distance")` | `DOUBLE` | 双精度近似数，默认不指定总位数 |

```java
/**
 * 【定点数】DECIMAL(12,2)
 * 范围为 -9,999,999,999.99 至 9,999,999,999.99。
 * 金额按元记录，12 位总位数中有 2 位小数。
 */
table.decimal("amount", 12, 2).defaultValue(0).comment("金额，单位元");
table.unsignedDecimal("quota", 10, 2).comment("非负额度");
table.floatType("temperature").nullable().comment("温度，单位℃");
table.doubleType("distance").comment("距离，单位米");
```

- `decimal`、`unsignedDecimal` 的总位数为 1–65。小数位数为 0–30，且不能大于总位数。例如只有一位整数时写 `table.decimal("digit", 1, 0)`。
- 两种浮点方法还支持 `(name, precision)` 和 `(name, precision, scale)`。只传总位数时小数位数为 2。总位数为 1–255，小数位数为 0–30 且不超过总位数。
- `table.floatType("reading", 8, 2)` 生成 `FLOAT(8,2)`，`table.doubleType("score", 8, 0)` 生成 `DOUBLE(8,0)`。MySQL 8.4 对这种限定位数的浮点写法发出弃用警告。新表优先使用不带位数的浮点类型。

## 字符与文本

`charType` 和 `string` 的长度按字符计。文本和二进制字段的容量按字节计，中文字符与字节数不能直接等同。

| Java 写法 | MySQL 类型 | 长度或容量 | 适合存放 |
| --- | --- | --- | --- |
| `table.charType("country", 2)` | `CHAR(2)` | 1–255 个字符，省略长度为 255 | 固定长度的编码 |
| `table.string("name", 100)` | `VARCHAR(100)` | 工具接受 1–65,535，省略长度为 255 | 名称、标题、短地址 |
| `table.tinyText("hint")` | `TINYTEXT` | 最多 255 字节 | 简短提示 |
| `table.text("description")` | `TEXT` | 最多 65,535 字节 | 描述、备注 |
| `table.mediumText("article")` | `MEDIUMTEXT` | 最多 16,777,215 字节 | 富文本、长文章 |
| `table.longText("archive")` | `LONGTEXT` | 类型上限 4,294,967,295 字节 | 大型文档，需评估读写成本 |

```java
table.charType("country", 2).comment("两位国家代码");
table.string("name", 100).comment("展示名称");
table.string("source_code", 64).charset("ascii").collation("ascii_bin").unique();
table.text("description").nullable().comment("补充说明");
```

实际可建的 `VARCHAR` 长度还受字符集、整行字节数和索引长度限制。超大文本的读写还受连接与服务端限制。示例中的 `ascii_bin` 用于区分 ASCII 编码的大小写，仅适合内容确定为 ASCII 的字段。

## 日期与时间

| Java 写法 | MySQL 类型 | 范围与特点 |
| --- | --- | --- |
| `table.year("birth_year")` | `YEAR` | 1901–2155 和 0000，只保留年份 |
| `table.date("birthday")` | `DATE` | 日历日期，例如 `2026-12-16` |
| `table.time("duration")` | `TIME` | 时分秒或时长，可为负，也可超过 24 小时 |
| `table.timeTz("sunrise")` | `TIME` | 与 `time` 同型，不保存时区偏移 |
| `table.dateTime("starts_at")` | `DATETIME` | 日历日期与时间，不随 MySQL 会话时区自动换算 |
| `table.dateTimeTz("ends_at", 3)` | `DATETIME(3)` | 毫秒精度，不保存时区偏移 |
| `table.timestamp("reported_at")` | `TIMESTAMP` | 按会话时区与 UTC 互转 |
| `table.timestampTz("received_at", 6)` | `TIMESTAMP(6)` | 微秒精度，仍不保存原始时区偏移 |

除 `year`、`date` 外，上表方法均可追加一个 `precision`，表示小数秒位数，取值 0–6，默认 0。若需要还原采集地点的时区，请另外保存时区标识。

```java
table.date("service_day").comment("服务日期");
table.time("elapsed", 3).comment("耗时，精确到毫秒");
table.dateTime("scheduled_at").nullable().comment("计划执行时间");
/**
 * 【自动时间】TIMESTAMP(6)
 * 插入时省略该列，数据库按当前时间填入，保留 6 位小数秒。
 * useCurrent() 只设置默认值，普通更新不会自动刷新该列。
 */
table.timestamp("received_at", 6).useCurrent().comment("数据库接收时间");
```

### 一次生成创建和更新时间

下列每行都是一种独立选择，都会添加可空的 `created_at` 与 `updated_at`。它们只定义列，不自动填写时间。均支持省略精度或传入 0–6。

| Java 写法 | 两列的实际类型 |
| --- | --- |
| `table.datetimes()` | `DATETIME NULL` |
| `table.timestamps(3)` | `TIMESTAMP(3) NULL` |
| `table.nullableTimestamps()` | `TIMESTAMP NULL`，与 `timestamps()` 相同 |
| `table.timestampsTz(6)` | `TIMESTAMP(6) NULL`，不额外生成时区列 |

需要 `create_time`、`update_time` 及数据库自动更新时间时，查阅[芋道公共字段](#芋道公共字段)。

## 布尔与其他数据类型

| Java 写法 | MySQL 类型 | 特点 |
| --- | --- | --- |
| `table.bool("confirmed")` | `TINYINT(1)` | 约定 0 为假、1 为真。类型本身不把允许值限制为 0 和 1 |
| `table.enumType("level", "easy", "hard")` | `ENUM('easy','hard')` | 至少提供一个候选值，适合稳定的有限集合 |
| `table.json("options")` | `JSON` | 配置、附加属性等结构化内容 |
| `table.jsonb("metadata")` | `JSON` | 本工具在 MySQL 下与 `json` 相同，不生成 PostgreSQL 类型 |
| `table.binary("payload")` | `BLOB` | 最多 65,535 字节，适合二进制片段 |
| `table.uuid("external_id")` | `CHAR(36)` | 保存带连字符的 UUID 文本，应用负责生成，唯一性另行声明 |

```java
table.bool("confirmed").defaultValue(false).comment("是否确认");
table.enumType("level", "easy", "hard").defaultValue("easy").comment("难度");
table.json("options").nullable().comment("附加选项");
table.uuid("external_id").unique().comment("外部唯一标识");
```

## 网络地址

```java
table.ipAddress("visitor_ip").nullable().comment("访问者 IP"); // VARCHAR(45)，容纳 IPv4 或 IPv6 文本
table.macAddress("device_mac").comment("设备 MAC");          // VARCHAR(17)，例如 00:1A:2B:3C:4D:5E
```

两种方法只决定列类型和长度。写入前由应用校验和统一文本格式，尤其要注意同一地址的不同表示形式。

## 空间字段

| Java 写法 | MySQL 类型 | 用途 |
| --- | --- | --- |
| `table.point("position")` | `POINT` | 单个坐标点 |
| `table.lineString("route")` | `LINESTRING` | 一条由有序坐标点组成的路线 |
| `table.polygon("boundary")` | `POLYGON` | 具有闭合边界的区域 |
| `table.multiPoint("sites")` | `MULTIPOINT` | 多个离散站点 |
| `table.multiLineString("routes")` | `MULTILINESTRING` | 多条路线 |
| `table.multiPolygon("zones")` | `MULTIPOLYGON` | 多个不连续的区域 |
| `table.geometry("shape")` | `GEOMETRY` | 一列允许存放不同几何类型 |
| `table.geometryCollection("shapes")` | `GEOMETRYCOLLECTION` | 一个集合中容纳点、线、面等对象 |

```java
table.point("location", 4326).nullable().comment("设备位置");
```

`point(name, srid)` 的第二个参数指定空间参考系编号。编号必须非负，并且数据库中存在对应参考系。写入时几何对象的 SRID 应匹配该列。声明空间列不会自动创建空间索引。

## 组合字段与软删除

### 多态关联

一个附件可能属于文章，也可能属于评论。用一列保存对象类型，另一列保存对应的业务编号，查询时同时限定两者。

```java
// 【必填关联】同时生成 owner_type、owner_id 及两列的联合索引。
table.morphs("owner");
// 【可选关联】两列均可空，使用指定的索引名。
table.nullableMorphs("source", "idx_source");
```

| 写法 | 自动创建的两列 | 普通联合索引顺序 |
| --- | --- | --- |
| `table.morphs("owner")` | `owner_type VARCHAR(255) NOT NULL`、`owner_id BIGINT UNSIGNED NOT NULL` | `owner_type, owner_id` |
| `table.nullableMorphs("source", "idx_source")` | `source_type VARCHAR(255) NULL`、`source_id BIGINT UNSIGNED NULL` | `source_type, source_id` |

两个方法都可省略索引名。编号列引用业务对象的 ID，不自增，也不自动创建外键。可空版本是否要求两列同时有值，由业务规则决定。

### 登录记忆与删除时间

| Java 写法 | 实际展开 | 特点 |
| --- | --- | --- |
| `table.rememberToken()` | `remember_token VARCHAR(100) NULL` | 只声明字段，不生成登录凭证 |
| `table.softDeletes()` | `deleted_at DATETIME NULL` | 用时间表示删除状态 |
| `table.softDeletes("removed_at", 3)` | `removed_at DATETIME(3) NULL` | 指定列名和小数秒精度 |
| `table.softDeletesTz()` | `deleted_at DATETIME NULL` | 与 `softDeletes` 支持相同参数，不保留时区偏移 |

两个删除时间方法均可传入 `()`、`(name)` 或 `(name, precision)`。它们不会自动记录删除时间。数据操作 `softDelete()`、`restore()` 使用的是下节的 `deleted` 标记列，不会修改 `deleted_at`。

## 芋道公共字段

```java
table.tenant();
table.sort();
table.operatorBy();
table.deleted();
```

| Java 写法 | 自动生成的列 | 默认行为 |
| --- | --- | --- |
| `table.tenant()` | `tenant_id BIGINT NOT NULL` | 默认 0，有符号。只创建列，不自动隔离租户 |
| `table.sort()` | `sort INT NOT NULL` | 默认 0，查询时仍需指定排序 |
| `table.operatorBy()` | `creator`、`updater` | 两列均为 `VARCHAR(64) NULL`，默认空字符串，操作人由业务填写 |
| 同一次 `operatorBy()` 调用 | `create_time`、`update_time` | 两列均为 `DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`，后者另有 `ON UPDATE CURRENT_TIMESTAMP` |
| `table.deleted()` | `deleted BIT(1) NOT NULL` | 默认 `b'0'`，用于标记逻辑删除 |

使用 `TenantBaseDO`、`BaseDO` 时先对照实体。框架使用 `create_time`、`update_time` 时应替换模板里的 `datetimes()`，避免多出另一组时间列。

## 字段修饰符

修饰符跟在返回 `Column` 的字段方法后。顺序清晰的常用写法是先声明类型，再指定空值、默认值和注释，最后声明单列索引。批量生成列的 `operatorBy()`、`datetimes()`、`morphs()` 等方法不支持继续链式修改。

| 修饰符 | 示例 | 约束与效果 |
| --- | --- | --- |
| `nullable()` | `table.string("memo").nullable()` | 允许 NULL。也可以用 `.nullable(false)` 明确指定非空 |
| `defaultValue(value)` | `table.integer("sort_no").defaultValue(0)` | 字面量默认值。空字符串、0、NULL 含义不同 |
| `comment(text)` | `table.integer("delay").comment("延迟，单位毫秒")` | 列注释。`table.comment("任务表")` 则设置表注释 |
| `unsigned()` | `table.integer("views").unsigned()` | 只适用于整数和 DECIMAL |
| `autoIncrement()` | `table.integer("id").unsigned().autoIncrement()` | 只适用于整数，新增时一并声明主键 |
| `useCurrent()` | `table.dateTime("created_at").useCurrent()` | 为 DATETIME 或 TIMESTAMP 设置当前时间默认值，沿用列精度 |
| `charset(value)` | `table.string("serial", 64).charset("ascii")` | 字符列的字符集 |
| `collation(value)` | `table.string("alias", 64).collation("utf8mb4_bin")` | 排序规则须匹配字符集，可能影响唯一性比较 |
| `first()` | `table.integer("priority").first()` | 仅改表，将列放在最前 |
| `after(column)` | `table.string("unit", 32).after("name")` | 仅改表，将列放在指定列之后 |
| `change()` | `table.string("name", 128).comment("名称").change()` | 仅改表，替换完整列定义，未声明的原属性可能丢失 |

`defaultValue` 支持字符串、布尔值、Java 数值包装类型、`BigDecimal`、`BigInteger`、`LocalDate`、`LocalTime`、`LocalDateTime` 和 `null`。数据库会按列类型检查值是否合法。字符串 `"CURRENT_TIMESTAMP"` 仍是字面量，要表达数据库当前时间请用 `.useCurrent()`。

## 主键与索引

### 单字段

```java
table.uuid("id").primary();
table.string("code", 64).comment("编码").unique();
table.string("email", 128).unique("uk_email");
table.unsignedBigInteger("owner_id").index();
table.tinyInteger("status").index("idx_status");
table.text("body").fullText();
```

`.primary()`、`.unique()`、`.index()`、`.fullText()` 分别声明主键、唯一索引、普通索引和全文索引。需要为全文索引命名时使用表级方法。已使用 `table.id()` 的表不要再声明第二个主键。

### 多字段

以下示例假定索引引用的列已存在。复合主键用于没有其他主键的表。

```java
table.primary(columns("user_id", "role_id"));
table.unique(columns("tenant_id", "code"), "uk_tenant_code");
table.index(columns("tenant_id", "status", "created_at"), "idx_tenant_status_time");
table.fullText(columns("title", "body"), "ft_title_body");
```

- `columns(...)` 由 `Migration` 提供，按传入顺序组合列名。普通、唯一和全文索引均可省略名称，自动名称由表名、列名和类型拼接。超过 64 个字符时手动指定短名称。
- 需要单列时也可用 `table.unique("code")`、`table.index("owner_id")`。**两个字符串参数的首项是索引名**。`table.unique("tenant_id", "code")` 只约束 `code`，会把 `tenant_id` 当索引名。联合唯一必须写 `table.unique(columns("tenant_id", "code"))`。
- 普通索引不保证唯一。增加唯一索引前检查已有重复值、可空性、字符比较规则及软删除记录。要让逻辑删除后可复用编码，必须另行设计并验证约束。

## 外键与参照动作

假设 `users.id` 是 `BIGINT UNSIGNED` 主键。删除用户时希望保留文章并清空作者，子表应允许作者编号为空。

```java
table.unsignedBigInteger("user_id").nullable().comment("作者编号");
table.foreign("user_id").references("id").on("users").onDelete("set null");
```

单列和复合外键都可追加约束名。下面的复合外键要求父表有对应的 `(tenant_id, id)` 主键或唯一键，子表已声明对应列，列类型、符号和顺序匹配。

```java
table.foreign(columns("tenant_id", "user_id"), "fk_tenant_user")
    .references(columns("tenant_id", "id"))
    .on("users")
    .onUpdate("cascade")
    .onDelete("restrict");
```

`references(...)` 指定父表列，`on(...)` 指定同库父表。`onDelete(...)` 控制删除父记录时的动作，`onUpdate(...)` 控制父键值变化时的动作。两端列数必须一致，给存量表新增外键前先核对孤立记录。

| 动作 | 删除父记录 | 更新父键 |
| --- | --- | --- |
| `cascade` | 删除关联子记录 | 同步更新子表外键 |
| `restrict` | 仍有引用时阻止删除 | 仍有引用时阻止更新 |
| `no action` | 在 InnoDB 中与 RESTRICT 同样阻止删除 | 在 InnoDB 中与 RESTRICT 同样阻止更新 |
| `set null` | 子表外键置空，要求相关列可空 | 同样置空 |
| `set default` | 工具拒绝生成 | 工具拒绝生成 |

外键动作针对实际的删除或键值变化。只更新 `deleted` 标记不会触发外键的删除动作。不要用 `set default` 表达自动恢复默认值，InnoDB 不能按该语义执行。

## 增量改表

已执行的迁移保留原样，另建更高版本。下例假定 `user_balance` 已有 `amount` 和 `remark` 两列。新增列直接写字段方法，修改已有列必须追加 `.change()`。

```java
schema.table("user_balance", table -> {
    table.string("currency", 3).nullable().comment("币种").after("amount");
    table.string("remark", 512).nullable().comment("备注").change();
    table.index(columns("tenant_id", "currency"), "idx_tenant_currency");
});
```

`.change()` 要完整重述类型、长度、默认值、可空性和注释等需要保留的属性。新增必填列时先核对旧记录如何取值，必要时分版本完成加列、回填和收紧约束。

### 修改与移除速查

下列操作互相独立，只在目标表、列或约束与预期一致时选用。删除列或表会丢失数据。MySQL 结构变更可能隐式提交，不能依赖普通事务一次撤销。

| 目标 | 在 `schema.table(...)` 的回调内调用 |
| --- | --- |
| 重命名列 | `table.renameColumn("remark", "memo")` |
| 删除单列或多列 | `table.dropColumn("remark")` 或 `table.dropColumn(columns("old_code", "old_name"))` |
| 删除公共时间列 | `table.dropTimestamps()` 移除 `created_at`、`updated_at` |
| 删除软删除时间列 | `table.dropSoftDeletes()` 默认移除 `deleted_at`，自定义列名用 `table.dropSoftDeletes("removed_at")` |
| 修改索引名 | `table.renameIndex("idx_old", "idx_new")` |
| 移除普通索引或唯一索引 | `table.dropIndex("idx_old")` 或 `table.dropUnique("uk_old")` |
| 移除主键 | `table.dropPrimary()`，先核对自增列和外键依赖 |
| 移除外键 | `table.dropForeign("fk_tenant_user")`，不删除关联列和数据 |

表级操作在迁移方法内调用。使用 `schema.rename("old_table", "new_table")` 重命名表，`schema.drop("old_table")` 直接删除，`schema.dropIfExists("old_table")` 仅在表存在时删除。

`schema.hasTable("user_balance")` 和 `schema.hasColumn("user_balance", "amount")` 需要真实连接。包含这类动态判断的迁移无法静态预览。`preview-down` 只渲染 `down()`，不执行回退。
