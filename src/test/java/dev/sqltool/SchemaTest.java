package dev.sqltool;

import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Query;
import org.jooq.Record1;
import org.jooq.Result;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.jooq.tools.jdbc.MockConnection;
import org.jooq.tools.jdbc.MockExecuteContext;
import org.jooq.tools.jdbc.MockResult;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SchemaTest {

    private final DSLContext mysql = DSL.using(SQLDialect.MYSQL);
    private final List<Query> queries = new ArrayList<>();
    private final Schema schema = new Schema(mysql, queries::add);

    /** 原生浮点数保持类型，指定精度时不得丢失显式的 0 位小数。 */
    @Test
    void preservesFloatingPointTypesAndScale() {
        schema.create("readings", table -> {
            table.bool("enabled").defaultValue(true);
            table.floatType("temperature");
            table.floatType("voltage", 8);
            table.floatType("offset", 8, 0);
            table.doubleType("distance").nullable();
            table.doubleType("weight", 12);
            table.doubleType("longitude", 10, 6);
            table.doubleType("count", 8, 0);
        });
        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.contains("`enabled` tinyint(1) not null default true"), sql);
        assertTrue(sql.contains("`temperature` float not null"), sql);
        assertTrue(sql.contains("`voltage` float(8, 2)"), sql);
        assertTrue(sql.contains("`offset` float(8, 0)"), sql);
        assertTrue(sql.contains("`distance` double null"), sql);
        assertTrue(sql.contains("`weight` double(12, 2)"), sql);
        assertTrue(sql.contains("`longitude` double(10, 6)"), sql);
        assertTrue(sql.contains("`count` double(8, 0)"), sql);
    }

    /** 精度无效时不生成残缺 DDL。 */
    @Test
    void rejectsInvalidFloatingPointPrecision() {
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.floatType("a", 0, 0)));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.floatType("a", 1)));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.doubleType("a", 256, 2)));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.doubleType("a", 32, 31)));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.floatType("a", 8, -1)));
        assertTrue(queries.isEmpty());
    }

    /** 每种自增整数单独建表，避免一张表出现多个主键。 */
    @Test
    void createsSmallAutoIncrementKeys() {
        schema.create("t1", t -> t.tinyIncrements("id"));
        schema.create("t2", t -> t.smallIncrements("id"));
        schema.create("t3", t -> t.mediumIncrements("id"));
        var types = List.of("tinyint", "smallint", "mediumint");
        for (int i = 0; i < types.size(); i++) {
            String sql = mysql.renderInlined(queries.get(i));
            assertTrue(sql.contains("`id` " + types.get(i) + " unsigned not null auto_increment primary key"), sql);
        }
    }

    /** Tz 方法在 MySQL 下保留原列类型和小数秒精度，不额外生成时区列。 */
    @Test
    void mapsTimeZoneHelpersToMysqlTypes() {
        schema.create("events", t -> {
            t.year("event_year");
            t.timeTz("start_time");
            t.dateTimeTz("end_time", 3);
            t.timestampTz("recorded_at", 6).useCurrent();
            t.timestampsTz();
            t.softDeletesTz("removed_at", 3);
        });
        schema.create("logs", t -> {
            t.nullableTimestamps(3);
            t.softDeletesTz();
        });
        String events = mysql.renderInlined(queries.getFirst());
        assertTrue(events.contains("`event_year` year not null, `start_time` time not null, `end_time` datetime(3) not null"), events);
        assertTrue(events.contains("`recorded_at` timestamp(6) not null default current_timestamp(6)"), events);
        assertTrue(events.contains("`created_at` timestamp null, `updated_at` timestamp null, `removed_at` datetime(3) null"), events);
        String logs = mysql.renderInlined(queries.getLast());
        assertTrue(logs.contains("`created_at` timestamp(3) null, `updated_at` timestamp(3) null, `deleted_at` datetime null"), logs);
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.timeTz("a", 7)));
    }

    /** POINT 和 MULTIPOINT 的类型名也以 int 结尾，但不允许整数修饰符。 */
    @Test
    void rendersSpatialAndAddressTypes() {
        schema.create("maps", t -> {
            t.ipAddress("ip");
            t.macAddress("mac");
            t.point("location", 4326).nullable();
            t.lineString("route");
            t.polygon("boundary");
            t.multiPoint("sites");
            t.multiLineString("routes");
            t.multiPolygon("zones");
            t.geometry("shape");
            t.geometryCollection("shapes");
        });
        String sql = mysql.renderInlined(queries.getFirst());
        for (String expected : List.of("`ip` varchar(45)", "`mac` varchar(17)", "`location` point srid 4326 null",
                "`route` linestring", "`boundary` polygon", "`sites` multipoint", "`routes` multilinestring",
                "`zones` multipolygon", "`shape` geometry", "`shapes` geometrycollection")) {
            assertTrue(sql.contains(expected), sql);
        }
        assertThrows(IllegalStateException.class, () -> schema.create("t", t -> t.point("a").autoIncrement()));
        assertThrows(IllegalStateException.class, () -> schema.create("t", t -> t.multiPoint("b").unsigned()));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.point("a", -1)));
    }

    /** 多态关联必须成对设置可空性，并按类型和编号顺序建立索引。 */
    @Test
    void expandsPolymorphicReferences() {
        schema.create("links", t -> {
            t.morphs("owner");
            t.nullableMorphs("subject", "idx_subject");
            t.rememberToken();
        });
        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.contains("`owner_type` varchar(255) not null, `owner_id` bigint unsigned not null"), sql);
        assertTrue(sql.contains("index `links_owner_type_owner_id_index` (`owner_type`, `owner_id`)"), sql);
        assertTrue(sql.contains("`subject_type` varchar(255) null, `subject_id` bigint unsigned null"), sql);
        assertTrue(sql.contains("index `idx_subject` (`subject_type`, `subject_id`)"), sql);
        assertTrue(sql.contains("`remember_token` varchar(100) null"), sql);
        assertFalse(sql.contains("auto_increment"), sql);
    }

    /** 有符号和无符号定点数共享默认值，显式指定的 0 位小数不能被覆盖。 */
    @Test
    void rendersDecimalDefaultsAndExplicitScale() {
        schema.create("amounts", table -> {
            table.decimal("price");
            table.decimal("amount", 12).nullable();
            table.decimal("quantity", 10, 0);
            table.unsignedDecimal("balance");
            table.unsignedDecimal("credit", 12).defaultValue(0);
            table.unsignedDecimal("rate", 9, 4);
        });

        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.contains("`price` decimal(8, 2) not null"), sql);
        assertTrue(sql.contains("`amount` decimal(12, 2) null"), sql);
        assertTrue(sql.contains("`quantity` decimal(10, 0) not null"), sql);
        assertTrue(sql.contains("`balance` decimal(8, 2) unsigned not null"), sql);
        assertTrue(sql.contains("`credit` decimal(12, 2) unsigned not null default 0"), sql);
        assertTrue(sql.contains("`rate` decimal(9, 4) unsigned not null"), sql);
    }

    /** 省略 scale 时仍在完整方法中校验总位数与小数位数。 */
    @Test
    void validatesShortDecimalOverloads() {
        assertThrows(IllegalArgumentException.class, () -> schema.table("t", t -> t.decimal("a", 1)));
        assertThrows(IllegalArgumentException.class, () -> schema.table("t", t -> t.unsignedDecimal("a", 66)));
        assertThrows(IllegalArgumentException.class, () -> schema.table("t", t -> t.decimal("a", 0, 0)));
        assertTrue(queries.isEmpty());
    }

    /** 整数列按自增、无符号的顺序传参，省略时沿用原有类型和索引命名。 */
    @Test
    void rendersOptionalIntegerAndTextArguments() {
        schema.create("items", table -> {
            table.unsignedBigInteger("id", true);
            table.integer("counter", false, true);
            table.mediumInteger("position", false);
            table.unsignedSmallInteger("quantity", false);
            table.tinyInteger("state", false, false);
            table.charType("code");
            table.uuid("external_id");
            table.text("body");
            table.fullText(List.of("code", "body"));
        });

        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.contains("`id` bigint unsigned not null auto_increment primary key"), sql);
        assertTrue(sql.contains("`counter` int unsigned not null"), sql);
        assertTrue(sql.contains("`position` mediumint not null"), sql);
        assertTrue(sql.contains("`quantity` smallint unsigned not null"), sql);
        assertTrue(sql.contains("`state` tinyint not null"), sql);
        assertTrue(sql.contains("`code` char(255) not null"), sql);
        assertTrue(sql.contains("`external_id` char(36) not null"), sql);
        assertTrue(sql.contains("fulltext index `items_code_body_fulltext` (`code`, `body`)"), sql);
    }

    /** 检查官方模板的时间列、列级索引和列在前的组合索引写法。 */
    @Test
    void rendersFluentColumnOptionsAndKeys() {
        schema.create("demo_posts", table -> {
            table.bigIncrements("id");
            table.string("slug").charset("ascii").collation("ascii_bin").unique();
            table.unsignedInteger("views").defaultValue(0).index("idx_views");
            table.enumType("state", "draft", "writer's choice").defaultValue("draft");
            table.bool("visible").defaultValue(false);
            table.longText("content").nullable();
            table.dateTime("published_at", 3).useCurrent();
            table.datetimes();
            table.softDeletes();
            table.index(List.of("state", "views"));
            table.unique(List.of("slug", "state"), "uk_slug_state");
        });
        String ddl = mysql.renderInlined(queries.getFirst());
        assertTrue(ddl.contains("`slug` varchar(255) character set `ascii` collate `ascii_bin` not null"), ddl);
        assertTrue(ddl.contains("unique index `demo_posts_slug_unique` (`slug`)"), ddl);
        assertTrue(ddl.contains("index `idx_views` (`views`)"), ddl);
        assertTrue(ddl.contains("`views` int unsigned not null default 0"), ddl);
        assertTrue(ddl.contains("enum('draft', 'writer''s choice')"), ddl);
        assertTrue(ddl.contains("`visible` tinyint(1) not null default false"), ddl);
        assertTrue(ddl.contains("`content` longtext null"), ddl);
        assertTrue(ddl.contains("datetime(3) not null default current_timestamp(3)"), ddl);
        assertTrue(ddl.contains("`created_at` datetime null, `updated_at` datetime null, `deleted_at` datetime null"), ddl);
        assertTrue(ddl.contains("index `demo_posts_state_views_index` (`state`, `views`)"), ddl);
        assertTrue(ddl.contains("unique index `uk_slug_state` (`slug`, `state`)"), ddl);
    }

    /** 复合主键不要求额外的自增 ID，改表时生成列位置及索引子句。 */
    @Test
    void rendersCompositePrimaryKeyAndAlterClauses() {
        schema.create("post_tag", table -> {
            table.unsignedBigInteger("post_id");
            table.unsignedSmallInteger("tag_id");
            table.primary(List.of("post_id", "tag_id"));
        });
        schema.table("post_tag", table -> {
            table.charType("code", 12).first().unique("uk_code");
            table.timestamp("saved_at", 6).nullable().after("tag_id").index();
            table.renameIndex("idx_old", "idx_new");
        });
        String create = mysql.renderInlined(queries.getFirst());
        assertTrue(create.contains("primary key (`post_id`, `tag_id`)"), create);
        String alter = mysql.renderInlined(queries.getLast());
        assertTrue(alter.contains("add column `code` char(12) not null first, add unique index `uk_code`"), alter);
        assertTrue(alter.contains("timestamp(6) null after `tag_id`, add index `post_tag_saved_at_index`"), alter);
        assertTrue(alter.contains("rename index `idx_old` to `idx_new`"), alter);
    }

    /** 显式声明主键和自增的先后顺序不影响最终定义。 */
    @Test
    void emitsPrimaryKeyOnce() {
        schema.create("events", t -> t.integer("id").primary().autoIncrement());
        assertEquals(1, mysql.renderInlined(queries.getFirst()).split("primary key", -1).length - 1);
    }

    /** 不把无效属性或精度提交给执行器。 */
    @Test
    void rejectsUnsupportedModifiers() {
        assertThrows(IllegalStateException.class, () -> schema.create("t", t -> t.text("a").unsigned()));
        assertThrows(IllegalStateException.class, () -> schema.create("t", t -> t.integer("a").useCurrent()));
        assertThrows(IllegalStateException.class, () -> schema.create("t", t -> t.string("a").first()));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.timestamps(7)));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.enumType("state")));
        assertThrows(IllegalArgumentException.class, () -> schema.create("t", t -> t.string("x".repeat(64)).index()));
        assertTrue(queries.isEmpty());
    }

    /** 验证建表保留公共字段，并转义名称、默认值和注释。 */
    @Test
    void createsTableWithAuditFieldsAndEscapedLiterals() {
        schema.create("demo_metric_template", table -> {
            table.id();
            table.tenant();
            table.string("display`name", 100).nullable().defaultValue("设备'指标");
            table.tinyInteger("status").defaultValue(1);
            table.decimal("threshold", 9, 2).defaultValue(new BigDecimal("1.25"));
            table.json("config").defaultValue("{}");
            table.dateTime("valid_until").nullable().defaultValue(null);
            table.timestamp("reported_at");
            table.sort();
            table.operatorBy();
            table.deleted();
            table.unique("uk_tenant_name", "tenant_id", "display`name");
            table.index("idx_sort", "sort");
            table.comment("演示的'指标模板");
        });

        assertEquals(1, queries.size());
        String ddl = mysql.renderInlined(queries.getFirst());
        assertTrue(ddl.startsWith("create table `demo_metric_template` ("), ddl);
        assertTrue(ddl.contains("`id` bigint unsigned not null auto_increment primary key"), ddl);
        assertTrue(ddl.contains("`tenant_id` bigint not null default 0 comment '租户编号'"), ddl);
        assertTrue(ddl.contains("`display``name` varchar(100) null default '设备''指标'"), ddl);
        assertTrue(ddl.contains("`status` tinyint not null default 1"), ddl);
        assertTrue(ddl.contains("`threshold` decimal(9, 2) not null default 1.25"), ddl);
        assertTrue(ddl.contains("`config` json not null default ('{}')"), ddl);
        assertTrue(ddl.contains("`valid_until` datetime null default null"), ddl);
        assertTrue(ddl.contains("`reported_at` timestamp not null"), ddl);
        assertTrue(ddl.contains("`sort` int not null default 0"), ddl);
        assertTrue(ddl.contains("`creator` varchar(64) null default '' comment '创建者'"), ddl);
        assertTrue(ddl.contains("`create_time` datetime not null default current_timestamp comment '创建时间'"), ddl);
        assertTrue(ddl.contains("`updater` varchar(64) null default '' comment '更新者'"), ddl);
        assertTrue(ddl.contains("`update_time` datetime not null default current_timestamp on update current_timestamp"), ddl);
        assertTrue(ddl.contains("`deleted` bit(1) not null default b'0'"), ddl);
        assertTrue(ddl.contains("unique index `uk_tenant_name` (`tenant_id`, `display``name`)"), ddl);
        assertTrue(ddl.contains("index `idx_sort` (`sort`)"), ddl);
        assertTrue(ddl.endsWith("engine = InnoDB default character set = utf8mb4"
                + " collate = utf8mb4_unicode_ci comment = '演示的''指标模板'"), ddl);
    }

    /** 验证同一张表的变更生成单条 ALTER TABLE，重命名和删除各生成一条 DDL。 */
    @Test
    void altersRenamesAndDropsTable() {
        schema.table("demo_metric_template", table -> {
            table.string("display_name", 200).nullable().comment("显示名").change();
            table.bigInteger("type_id").defaultValue(0L);
            table.renameColumn("old_name", "new_name");
            table.dropColumn("legacy");
            table.dropIndex("idx_sort");
            table.unique("uk_type_sort", "type_id", "sort");
            table.comment("修改后的指标模板");
        });
        schema.rename("demo_metric_template", "demo_metric_template_archive");
        schema.drop("demo_metric_template_archive");

        assertEquals(List.of(
                "alter table `demo_metric_template` modify column `display_name` varchar(200) null comment '显示名', "
                        + "add column `type_id` bigint not null default 0, rename column `old_name` to `new_name`, "
                        + "drop column `legacy`, drop index `idx_sort`, add unique index `uk_type_sort` (`type_id`, `sort`), "
                        + "comment = '修改后的指标模板'",
                "rename table `demo_metric_template` to `demo_metric_template_archive`",
                "drop table `demo_metric_template_archive`"), queries.stream().map(mysql::renderInlined).toList());
    }

    /** 验证不支持的声明及空改表回调不会输出 DDL。 */
    @Test
    void rejectsInvalidDeclarationsBeforeEmittingDdl() {
        assertThrows(IllegalStateException.class,
                () -> schema.create("demo_metric_template", table -> table.string("name", 100).change()));
        assertThrows(IllegalStateException.class,
                () -> schema.create("demo_metric_template", table -> table.dropColumn("name")));
        assertThrows(IllegalArgumentException.class,
                () -> schema.create("demo_metric_template", table -> table.index("idx_name", "name")));
        assertThrows(IllegalArgumentException.class,
                () -> schema.table("demo_metric_template", table -> table.index("idx_name", new String[0])));
        assertThrows(IllegalArgumentException.class,
                () -> schema.table("demo_metric_template", table -> table.string("name", 0)));
        assertThrows(IllegalArgumentException.class,
                () -> schema.table("demo_metric_template", table -> table.decimal("threshold", 5, 6)));
        assertThrows(IllegalArgumentException.class,
                () -> schema.table("demo_metric_template", table -> table.integer("num").defaultValue(DSL.val(1))));
        schema.table("demo_metric_template", table -> { });
        assertTrue(queries.isEmpty());
    }

    /** 验证表和列按当前数据库查询，表名和列名由 JDBC 参数绑定。 */
    @Test
    void checksTableAndColumnInCurrentDatabase() {
        List<MockExecuteContext> reads = new ArrayList<>();
        Field<Boolean> exists = DSL.field(DSL.name("exists"), Boolean.class);
        MockConnection connection = new MockConnection(context -> {
            reads.add(context);
            Result<Record1<Boolean>> result = mysql.newResult(exists);
            result.add(mysql.newRecord(exists).values(reads.size() == 1));
            return new MockResult[]{new MockResult(1, result)};
        });
        Schema connected = new Schema(DSL.using(connection, SQLDialect.MYSQL), queries::add);

        assertTrue(connected.hasTable("demo_metric_template"));
        assertFalse(connected.hasColumn("demo_metric_template", "missing_column"));
        assertEquals(2, reads.size());
        assertTrue(reads.getFirst().sql().contains("`information_schema`.`TABLES`"));
        assertTrue(reads.getLast().sql().contains("`information_schema`.`COLUMNS`"));
        assertTrue(reads.stream().allMatch(read -> read.sql().contains("`TABLE_SCHEMA` = database()")));
        assertArrayEquals(new Object[]{"demo_metric_template", "BASE TABLE"}, reads.getFirst().bindings());
        assertArrayEquals(new Object[]{"demo_metric_template", "missing_column"}, reads.getLast().bindings());
        assertTrue(queries.isEmpty());
    }

}
