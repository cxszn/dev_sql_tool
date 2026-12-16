# Java 表定义与增量迁移

## 类与版本

在目标迁移工程的 `src/main/java/db/migration/` 或业务子包内编写公开类，包名与目录一致。优先用 `gen:migration` 取得未占用的版本，保留 `VyyyyMMdd四位序号__英文说明` 的双下划线。版本在所有子包中必须唯一。合并分支时核对顺序和对已执行版本的依赖。

以下为示例，不直接复用示例版本号、表名、索引或业务规则。

```java
package db.migration;

import dev.sqltool.Migration;

public class V202612150001__CreateDemoMetricsTable extends Migration {
    /** 每个租户内编码唯一，逻辑删除后仍保留原编码。 */
    @Override
    public void up() {
        schema.create("demo_metrics", table -> {
            table.comment("指标定义");
            table.bigIncrements("id");
            table.unsignedBigInteger("tenant_id").comment("租户编号");
            table.string("code", 64).comment("指标编码");
            table.string("name", 100).comment("指标名称");
            table.bool("deleted").defaultValue(false).comment("是否删除");
            table.unique(columns("tenant_id", "code"), "uk_tenant_code");
        });
    }

    /** 只供反向预览。执行这条语句会丢失整张表。 */
    @Override
    public void down() {
        schema.dropIfExists("demo_metrics");
    }
}
```

## 字段和约束

查询可用列类型、重载、默认值和约束时，按需查阅同目录的[数据库迁移字段手册](fields.md)。

- 一行一个字段，明确长度、精度、可空性、默认值、单位和业务含义。默认列非空，允许为空时写 `.nullable()`。默认值用 `.defaultValue(...)`，普通整数可直接传 `0`。当前时间默认值用 `.useCurrent()`。
- 布尔标记用 `bool()`。使用 `charType()`、`enumType()`、`floatType()`、`doubleType()`。金额优先用 `decimal("amount", 12, 2)`。省略小数位数默认 2，显式 0 有独立含义。浮点类型不传位数时生成原生 FLOAT 或 DOUBLE。
- `datetimes()` 与 `timestamps()` 都添加可空的 `created_at`、`updated_at`。按项目实体决定是否保留模板时间列。不要与同名手写列重复。MySQL 的 `Tz` 方法不会保存时区偏移。
- 单列索引优先写 `table.string("slug", 100).unique()`。多列用 `table.index(columns("tenant_id", "status"))`、`table.primary(columns("post_id", "tag_id"))`，名称需要时放在字段集合后。禁止把 `table.unique("tenant_id", "code")` 当联合唯一索引，该重载把第一个参数当索引名。
- 新增唯一约束前核对存量重复值、租户范围、NULL、排序规则及软删除语义。不要根据 `*_id` 自动添加外键。确需物理外键时核对列类型和有无符号、父键及孤立记录。示例 `table.foreign("author_id").references("id").on("users").onDelete("set null")` 要求子列可空。`cascade` 会改变关联记录，须先确认影响。禁止使用 `set default`。
- 用 `schema.table` 处理增量。新增必填列前评估旧记录和旧写入方，按需拆分加列、回填、收紧约束。使用 `.change()` 时必须重新声明要保留的列属性。工具不能表达原有属性时停止有损修改并说明缺口。

```java
schema.table("demo_metrics", table -> {
    table.string("unit", 32).nullable().comment("指标单位").after("name");
    table.index(columns("tenant_id", "unit"), "idx_tenant_unit");
});
```

执行前检查生成的 `up()` 和 `down()`，移除模板占位异常。缺少可靠的反向恢复办法时必须说明，禁止把删除既有数据当成无损回退。MySQL 建表和改表会隐式提交，数据变更应另建版本。
