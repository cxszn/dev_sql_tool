package dev.sqltool;

import org.jooq.DSLContext;
import org.jooq.Name;
import org.jooq.Query;
import org.jooq.QueryPart;
import org.jooq.impl.DSL;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.function.Supplier;

import static dev.sqltool.Schema.identifier;

/** 一张表的创建或变更定义。 */
public final class Blueprint {

    private final Name table;
    private final boolean creating;
    private final List<Supplier<QueryPart>> clauses = new ArrayList<>();
    private boolean hasColumns;
    private String comment;

    /** 创建用于新增表或修改现有表的定义。 */
    Blueprint(Name table, boolean creating) {
        this.table = table;
        this.creating = creating;
    }

    /** 声明名为 id 的无符号 bigint 自增主键。 */
    public Column id() {
        return id("id").comment("编号");
    }

    /** 指定自增主键列名。 */
    public Column id(String name) {
        return bigIncrements(name);
    }

    /** 声明无符号 bigint 自增主键。 */
    public Column bigIncrements(String name) {
        return unsignedBigInteger(name, true);
    }

    /** 声明无符号 int 自增主键。 */
    public Column increments(String name) {
        return unsignedInteger(name, true);
    }

    /** 声明租户编号列，默认值为 0。 */
    public Column tenant() {
        return bigInteger("tenant_id").defaultValue(0).comment("租户编号");
    }

    /** 省略长度时使用 Hyperf 默认的 255 个字符。 */
    public Column string(String name) {
        return string(name, 255);
    }

    /** 声明 varchar 列，length 是最大字符数。 */
    public Column string(String name, int length) {
        if (length < 1 || length > 65535) {
            throw new IllegalArgumentException("varchar 长度必须介于 1 和 65535");
        }
        return column(name, "varchar(" + length + ")");
    }

    /** 省略定长字符串长度时使用 Hyperf 默认值 255。 */
    public Column charColumn(String name) {
        return charColumn(name, 255);
    }

    /** 声明定长字符串，char 是 Java 关键字。 */
    public Column charColumn(String name, int length) {
        if (length < 1 || length > 255) {
            throw new IllegalArgumentException("char 长度必须介于 1 和 255");
        }
        return column(name, "char(" + length + ")");
    }

    /** 声明短文本。 */
    public Column tinyText(String name) {
        return column(name, "tinytext");
    }

    /** 声明文本。 */
    public Column text(String name) {
        return column(name, "text");
    }

    /** 声明中等长度文本。 */
    public Column mediumText(String name) {
        return column(name, "mediumtext");
    }

    /** 声明长文本。 */
    public Column longText(String name) {
        return column(name, "longtext");
    }

    /** 使用 MySQL BLOB 保存二进制内容。 */
    public Column binary(String name) {
        return column(name, "blob");
    }

    /** 声明 36 字符的 UUID 列。 */
    public Column uuid(String name) {
        return charColumn(name, 36);
    }

    /** 声明布尔列，boolean 是 Java 关键字。 */
    public Column booleanColumn(String name) {
        return column(name, "tinyint(1)");
    }

    /** 声明 MySQL 枚举，选项按字面值转义。 */
    public Column enumColumn(String name, String... values) {
        if (values.length == 0) {
            throw new IllegalArgumentException("枚举至少需要一个候选值");
        }
        return column(name, "enum").allowedValues(List.of(values));
    }

    /** 声明有符号 bigint 列。 */
    public Column bigInteger(String name) {
        return bigInteger(name, false);
    }

    /** 声明有符号 bigint 列，指定是否自增。 */
    public Column bigInteger(String name, boolean autoIncrement) {
        return bigInteger(name, autoIncrement, false);
    }

    /** 依次指定 bigint 列是否自增、是否无符号。 */
    public Column bigInteger(String name, boolean autoIncrement, boolean unsigned) {
        return integerColumn(name, "bigint", autoIncrement, unsigned);
    }

    /** 声明无符号 bigint 列。 */
    public Column unsignedBigInteger(String name) {
        return unsignedBigInteger(name, false);
    }

    /** 声明无符号 bigint 列，指定是否自增。 */
    public Column unsignedBigInteger(String name, boolean autoIncrement) {
        return bigInteger(name, autoIncrement, true);
    }

    /** 声明有符号 int 列。 */
    public Column integer(String name) {
        return integer(name, false);
    }

    /** 声明有符号 int 列，指定是否自增。 */
    public Column integer(String name, boolean autoIncrement) {
        return integer(name, autoIncrement, false);
    }

    /** 依次指定 int 列是否自增、是否无符号。 */
    public Column integer(String name, boolean autoIncrement, boolean unsigned) {
        return integerColumn(name, "int", autoIncrement, unsigned);
    }

    /** 声明无符号 int 列。 */
    public Column unsignedInteger(String name) {
        return unsignedInteger(name, false);
    }

    /** 声明无符号 int 列，指定是否自增。 */
    public Column unsignedInteger(String name, boolean autoIncrement) {
        return integer(name, autoIncrement, true);
    }

    /** 声明有符号 mediumint 列。 */
    public Column mediumInteger(String name) {
        return mediumInteger(name, false);
    }

    /** 声明有符号 mediumint 列，指定是否自增。 */
    public Column mediumInteger(String name, boolean autoIncrement) {
        return mediumInteger(name, autoIncrement, false);
    }

    /** 依次指定 mediumint 列是否自增、是否无符号。 */
    public Column mediumInteger(String name, boolean autoIncrement, boolean unsigned) {
        return integerColumn(name, "mediumint", autoIncrement, unsigned);
    }

    /** 声明无符号 mediumint 列。 */
    public Column unsignedMediumInteger(String name) {
        return unsignedMediumInteger(name, false);
    }

    /** 声明无符号 mediumint 列，指定是否自增。 */
    public Column unsignedMediumInteger(String name, boolean autoIncrement) {
        return mediumInteger(name, autoIncrement, true);
    }

    /** 声明有符号 smallint 列。 */
    public Column smallInteger(String name) {
        return smallInteger(name, false);
    }

    /** 声明有符号 smallint 列，指定是否自增。 */
    public Column smallInteger(String name, boolean autoIncrement) {
        return smallInteger(name, autoIncrement, false);
    }

    /** 依次指定 smallint 列是否自增、是否无符号。 */
    public Column smallInteger(String name, boolean autoIncrement, boolean unsigned) {
        return integerColumn(name, "smallint", autoIncrement, unsigned);
    }

    /** 声明无符号 smallint 列。 */
    public Column unsignedSmallInteger(String name) {
        return unsignedSmallInteger(name, false);
    }

    /** 声明无符号 smallint 列，指定是否自增。 */
    public Column unsignedSmallInteger(String name, boolean autoIncrement) {
        return smallInteger(name, autoIncrement, true);
    }

    /** 声明有符号 tinyint 列。 */
    public Column tinyInteger(String name) {
        return tinyInteger(name, false);
    }

    /** 声明有符号 tinyint 列，指定是否自增。 */
    public Column tinyInteger(String name, boolean autoIncrement) {
        return tinyInteger(name, autoIncrement, false);
    }

    /** 依次指定 tinyint 列是否自增、是否无符号。 */
    public Column tinyInteger(String name, boolean autoIncrement, boolean unsigned) {
        return integerColumn(name, "tinyint", autoIncrement, unsigned);
    }

    /** 声明无符号 tinyint 列。 */
    public Column unsignedTinyInteger(String name) {
        return unsignedTinyInteger(name, false);
    }

    /** 声明无符号 tinyint 列，指定是否自增。 */
    public Column unsignedTinyInteger(String name, boolean autoIncrement) {
        return tinyInteger(name, autoIncrement, true);
    }

    /** 将 Hyperf 的整数参数映射到已有列修饰符。 */
    private Column integerColumn(String name, String type, boolean autoIncrement, boolean unsigned) {
        Column column = column(name, type);
        if (unsigned) {
            column.unsigned();
        }
        return autoIncrement ? column.autoIncrement() : column;
    }

    /** 使用 Hyperf 默认精度 decimal(8, 2)。 */
    public Column decimal(String name) {
        return decimal(name, 8);
    }

    /** 指定总位数，省略小数位数时保留 2 位小数。 */
    public Column decimal(String name, int precision) {
        return decimal(name, precision, 2);
    }

    /** 声明定点数列，precision 为总位数，scale 为小数位数。 */
    public Column decimal(String name, int precision, int scale) {
        if (precision < 1 || precision > 65 || scale < 0 || scale > 30 || scale > precision) {
            throw new IllegalArgumentException("decimal 总位数须为 1 至 65，小数位数须为 0 至 30 且不大于总位数");
        }
        return column(name, "decimal(" + precision + ", " + scale + ")");
    }

    /** 使用默认精度的无符号定点数。 */
    public Column unsignedDecimal(String name) {
        return decimal(name).unsigned();
    }

    /** 指定无符号定点数的总位数，默认保留 2 位小数。 */
    public Column unsignedDecimal(String name, int precision) {
        return decimal(name, precision).unsigned();
    }

    /** 声明无符号定点数，precision 为总位数，scale 为小数位数。 */
    public Column unsignedDecimal(String name, int precision, int scale) {
        return decimal(name, precision, scale).unsigned();
    }

    /** 声明日期列。 */
    public Column date(String name) {
        return column(name, "date");
    }

    /** 声明时间列。 */
    public Column time(String name) {
        return time(name, 0);
    }

    /** 声明时间列，precision 为小数秒位数。 */
    public Column time(String name, int precision) {
        return temporal(name, "time", precision);
    }

    /** 声明 datetime 列。 */
    public Column dateTime(String name) {
        return dateTime(name, 0);
    }

    /** 声明日期时间列，precision 为小数秒位数。 */
    public Column dateTime(String name, int precision) {
        return temporal(name, "datetime", precision);
    }

    /** 声明 timestamp 列。 */
    public Column timestamp(String name) {
        return timestamp(name, 0);
    }

    /** 声明时间戳列，precision 为小数秒位数。 */
    public Column timestamp(String name, int precision) {
        return temporal(name, "timestamp", precision);
    }

    /** 生成有效的 MySQL 时间精度。 */
    private Column temporal(String name, String type, int precision) {
        if (precision < 0 || precision > 6) {
            throw new IllegalArgumentException("小数秒精度必须介于 0 和 6");
        }
        return column(name, precision == 0 ? type : type + "(" + precision + ")");
    }

    /** 按官方建表模板声明两个可空 datetime 列。 */
    public void datetimes() {
        datetimes(0);
    }

    /** 声明指定小数秒精度的创建和更新时间列。 */
    public void datetimes(int precision) {
        dateTime("created_at", precision).nullable();
        dateTime("updated_at", precision).nullable();
    }

    /** 声明两个可空 timestamp 列。 */
    public void timestamps() {
        timestamps(0);
    }

    /** 声明指定小数秒精度的创建和更新时间戳。 */
    public void timestamps(int precision) {
        timestamp("created_at", precision).nullable();
        timestamp("updated_at", precision).nullable();
    }

    /** 声明可空的删除时间，与 deleted 标记列不同。 */
    public Column softDeletes() {
        return softDeletes("deleted_at");
    }

    /** 指定记录删除时间的列名。 */
    public Column softDeletes(String name) {
        return softDeletes(name, 0);
    }

    /** 指定软删除时间列的小数秒精度。 */
    public Column softDeletes(String name, int precision) {
        return dateTime(name, precision).nullable();
    }

    /** 声明 MySQL 原生 JSON 列。 */
    public Column json(String name) {
        return column(name, "json");
    }

    /** 官方 MySQL 方言将 jsonb 映射到 json。 */
    public Column jsonb(String name) {
        return json(name);
    }

    /** 声明显示顺序列，默认值为 0。 */
    public Column sort() {
        return integer("sort").defaultValue(0).comment("显示顺序");
    }

    /** 声明创建者、创建时间、更新者和自动更新的更新时间。 */
    public void operatorBy() {
        string("creator", 64).nullable().defaultValue("").comment("创建者");
        dateTime("create_time").useCurrent().comment("创建时间");
        string("updater", 64).nullable().defaultValue("").comment("更新者");
        dateTime("update_time").useCurrent()
                .updateTimestamp().comment("更新时间");
    }

    /** 声明逻辑删除位，默认值为 b'0'。 */
    public Column deleted() {
        return column("deleted", "bit(1)").defaultExpression(DSL.sql("b'0'")).comment("是否删除");
    }

    /** 设置表注释，传入空字符串可以清空已有注释。 */
    public void comment(String text) {
        comment = Objects.requireNonNull(text, "表注释不能为空值");
    }

    /** 按传入的列顺序添加命名唯一索引。 */
    public void unique(String name, String... columns) {
        unique(List.of(columns), Objects.requireNonNull(name));
    }

    /** 单列唯一索引，按表名和列名命名。 */
    public void unique(String column) {
        unique(List.of(column));
    }

    /** 按 Hyperf 规则命名组合唯一索引。 */
    public void unique(List<String> columns) {
        unique(columns, null);
    }

    /** 按照列在前、名称在后的顺序创建唯一索引。 */
    public void unique(List<String> columns, String name) {
        addIndex("unique", name, columns);
    }

    /** 按传入的列顺序添加命名普通索引。 */
    public void index(String name, String... columns) {
        index(List.of(columns), Objects.requireNonNull(name));
    }

    /** 单列普通索引，按表名和列名命名。 */
    public void index(String column) {
        index(List.of(column));
    }

    /** 按 Hyperf 规则命名组合索引。 */
    public void index(List<String> columns) {
        index(columns, null);
    }

    /** 按照列在前、名称在后的顺序创建索引。 */
    public void index(List<String> columns, String name) {
        addIndex("index", name, columns);
    }

    /** 为一列或多列声明主键。 */
    public void primary(String... columns) {
        primary(List.of(columns));
    }

    /** 以指定顺序定义复合主键。 */
    public void primary(List<String> columns) {
        addIndex("primary", null, columns);
    }

    /** 省略全文索引名称时，按表名和列名自动命名。 */
    public void fullText(List<String> columns) {
        fullText(columns, null);
    }

    /** 添加全文索引。 */
    public void fullText(List<String> columns, String name) {
        addIndex("fulltext", name, columns);
    }

    /** 删除主键，不删除对应列。 */
    public void dropPrimary() {
        alter(DSL.sql("drop primary key"));
    }

    /** 按名称删除唯一索引。 */
    public void dropUnique(String name) {
        dropIndex(name);
    }

    /** 重命名已有索引。 */
    public void renameIndex(String from, String to) {
        alter(DSL.sql("rename index {0} to {1}", identifier(from), identifier(to)));
    }

    /** 删除 created_at 和 updated_at 两个列。 */
    public void dropTimestamps() {
        dropColumn("created_at");
        dropColumn("updated_at");
    }

    /** 删除默认的软删除时间列。 */
    public void dropSoftDeletes() {
        dropSoftDeletes("deleted_at");
    }

    /** 删除指定的软删除时间列。 */
    public void dropSoftDeletes(String name) {
        dropColumn(name);
    }

    /** 重命名现有列并保留列定义。 */
    public void renameColumn(String from, String to) {
        alter(DSL.sql("rename column {0} to {1}", identifier(from), identifier(to)));
    }

    /** 删除现有列及其数据。 */
    public void dropColumn(String name) {
        alter(DSL.sql("drop column {0}", identifier(name)));
    }

    /** 在同一次改表中按顺序删除多个列。 */
    public void dropColumn(List<String> columns) {
        columns.forEach(this::dropColumn);
    }

    /** 按名称删除现有普通索引或唯一索引。 */
    public void dropIndex(String name) {
        alter(DSL.sql("drop index {0}", identifier(name)));
    }

    /** 将本次声明渲染为一个建表或改表查询。 */
    Query toQuery(DSLContext dsl) {
        List<QueryPart> parts = new ArrayList<>(clauses.size() + 1);
        clauses.forEach(clause -> parts.add(clause.get()));
        if (creating) {
            if (!hasColumns) {
                throw new IllegalArgumentException("创建表时必须声明列");
            }
            QueryPart tableComment = comment == null ? DSL.sql("") : DSL.sql(" comment = {0}", DSL.inline(comment));
            return dsl.query("create table {0} ({1}) engine = InnoDB default character set = utf8mb4"
                    + " collate = utf8mb4_unicode_ci{2}", table, DSL.list(parts), tableComment);
        }
        if (comment != null) {
            parts.add(DSL.sql("comment = {0}", DSL.inline(comment)));
        }
        return parts.isEmpty() ? null : dsl.query("alter table {0} {1}", table, DSL.list(parts));
    }

    /** 收集列定义，在回调完成后读取链式配置。 */
    private Column column(String name, String type) {
        Column column = new Column(identifier(name), type, creating, this);
        hasColumns = true;
        clauses.add(column::toSql);
        return column;
    }

    /** 根据建表或改表场景添加索引子句。 */
    private void addIndex(String kind, String name, List<String> columns) {
        if (columns.isEmpty()) {
            throw new IllegalArgumentException("索引至少需要一列");
        }
        QueryPart columnsSql = DSL.list(columns.stream().map(Schema::identifier).toList());
        QueryPart index;
        if (kind.equals("primary")) {
            index = DSL.sql("primary key ({0})", columnsSql);
        } else {
            if (name == null) {
                name = (table.last() + "_" + String.join("_", columns) + "_" + kind)
                        .toLowerCase(Locale.ROOT).replace('-', '_').replace('.', '_');
            }
            if (name.codePointCount(0, name.length()) > 64) {
                throw new IllegalArgumentException("MySQL 索引名超过 64 个字符，请指定较短的索引名");
            }
            String keyword = kind.equals("index") ? kind : kind + " index";
            index = DSL.sql("{0} {1} ({2})", DSL.keyword(keyword), identifier(name), columnsSql);
        }
        clauses.add(() -> creating ? index : DSL.sql("add {0}", index));
    }

    /** 限定只能用于现有表的操作。 */
    private void alter(QueryPart clause) {
        if (creating) {
            throw new IllegalStateException("创建表时不能重命名或删除列和索引");
        }
        clauses.add(() -> clause);
    }

}
