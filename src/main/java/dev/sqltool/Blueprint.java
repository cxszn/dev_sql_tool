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

    /** 无符号 BIGINT 自增主键，最大值 18446744073709551615。 */
    public Column bigIncrements(String name) {
        return unsignedBigInteger(name, true);
    }

    /** 无符号 INT 自增主键，最大值 4294967295。 */
    public Column increments(String name) {
        return unsignedInteger(name, true);
    }

    /** 无符号 MEDIUMINT 自增主键，最大值 16777215。 */
    public Column mediumIncrements(String name) {
        return unsignedMediumInteger(name, true);
    }

    /** 无符号 SMALLINT 自增主键，最大值 65535。 */
    public Column smallIncrements(String name) {
        return unsignedSmallInteger(name, true);
    }

    /** 无符号 TINYINT 自增主键，最大值 255。 */
    public Column tinyIncrements(String name) {
        return unsignedTinyInteger(name, true);
    }

    /** 声明租户编号列，默认值为 0。 */
    public Column tenant() {
        return bigInteger("tenant_id").defaultValue(0).comment("租户编号");
    }

    /** 省略长度时使用 Hyperf 默认的 255 个字符。 */
    public Column string(String name) {
        return string(name, 255);
    }

    /** VARCHAR 变长字符串。length 按字符计，实际容量受字符集和整行字节数限制。 */
    public Column string(String name, int length) {
        if (length < 1 || length > 65535) {
            throw new IllegalArgumentException("varchar 长度必须介于 1 和 65535");
        }
        return column(name, "varchar(" + length + ")");
    }

    /** 省略定长字符串长度时使用 Hyperf 默认值 255。 */
    public Column charType(String name) {
        return charType(name, 255);
    }

    /** CHAR 定长字符串，length 为 1 至 255 个字符，适合固定长度的编码。 */
    public Column charType(String name, int length) {
        if (length < 1 || length > 255) {
            throw new IllegalArgumentException("char 长度必须介于 1 和 255");
        }
        return column(name, "char(" + length + ")");
    }

    /** TINYTEXT，最多 255 字节，多字节字符会减少可存储字符数。 */
    public Column tinyText(String name) {
        return column(name, "tinytext");
    }

    /** TEXT，最多 65535 字节，适合备注、描述等文本。 */
    public Column text(String name) {
        return column(name, "text");
    }

    /** MEDIUMTEXT，最多 16777215 字节，适合长文章和富文本。 */
    public Column mediumText(String name) {
        return column(name, "mediumtext");
    }

    /** LONGTEXT，类型上限为 4294967295 字节，实际传输还受包大小限制。 */
    public Column longText(String name) {
        return column(name, "longtext");
    }

    /** BLOB 二进制内容，最多 65535 字节，不进行字符集转换。 */
    public Column binary(String name) {
        return column(name, "blob");
    }

    /** CHAR(36) 存储含连字符的 UUID 文本，值由调用方生成。 */
    public Column uuid(String name) {
        return charType(name, 36);
    }

    /** 布尔标记映射到 TINYINT(1)，约定 0 为假、1 为真，可用 defaultValue(false) 设置默认值。 */
    public Column bool(String name) {
        return column(name, "tinyint(1)");
    }

    /** ENUM 适合有限且稳定的字符串集合，选项按字面值转义，修改列表需要改表。 */
    public Column enumType(String name, String... values) {
        if (values.length == 0) {
            throw new IllegalArgumentException("枚举至少需要一个候选值");
        }
        return column(name, "enum").allowedValues(List.of(values));
    }

    /** 有符号 BIGINT，范围为 -9223372036854775808 至 9223372036854775807。 */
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

    /** 无符号 BIGINT，范围为 0 至 18446744073709551615。超出 Java long 上限时需使用 BigInteger。 */
    public Column unsignedBigInteger(String name) {
        return unsignedBigInteger(name, false);
    }

    /** 声明无符号 bigint 列，指定是否自增。 */
    public Column unsignedBigInteger(String name, boolean autoIncrement) {
        return bigInteger(name, autoIncrement, true);
    }

    /** 有符号 INT，范围为 -2147483648 至 2147483647。 */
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

    /** 无符号 INT，范围为 0 至 4294967295。 */
    public Column unsignedInteger(String name) {
        return unsignedInteger(name, false);
    }

    /** 声明无符号 int 列，指定是否自增。 */
    public Column unsignedInteger(String name, boolean autoIncrement) {
        return integer(name, autoIncrement, true);
    }

    /** 有符号 MEDIUMINT，范围为 -8388608 至 8388607。 */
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

    /** 无符号 MEDIUMINT，范围为 0 至 16777215。 */
    public Column unsignedMediumInteger(String name) {
        return unsignedMediumInteger(name, false);
    }

    /** 声明无符号 mediumint 列，指定是否自增。 */
    public Column unsignedMediumInteger(String name, boolean autoIncrement) {
        return mediumInteger(name, autoIncrement, true);
    }

    /** 有符号 SMALLINT，范围为 -32768 至 32767。 */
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

    /** 无符号 SMALLINT，范围为 0 至 65535。 */
    public Column unsignedSmallInteger(String name) {
        return unsignedSmallInteger(name, false);
    }

    /** 声明无符号 smallint 列，指定是否自增。 */
    public Column unsignedSmallInteger(String name, boolean autoIncrement) {
        return smallInteger(name, autoIncrement, true);
    }

    /** 有符号 TINYINT，范围为 -128 至 127。 */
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

    /** 无符号 TINYINT，范围为 0 至 255。 */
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

    /** FLOAT 单精度近似数，适合允许舍入误差的测量值。精确金额请用 decimal。 */
    public Column floatType(String name) {
        return column(name, "float");
    }

    /** 显式指定总位数时默认保留两位小数。MySQL 8.4 已弃用限定位数的写法。 */
    public Column floatType(String name, int precision) {
        return floatType(name, precision, 2);
    }

    /** 显式生成 FLOAT(M,D)。precision 为总位数，scale 为小数位数，新表优先用 {@link #floatType(String)}。 */
    public Column floatType(String name, int precision, int scale) {
        return floatingPoint(name, "float", precision, scale);
    }

    /** DOUBLE 双精度近似数，比 FLOAT 保留更多有效数字，仍可能有舍入误差。 */
    public Column doubleType(String name) {
        return column(name, "double");
    }

    /** 显式指定总位数时默认保留两位小数。MySQL 8.4 已弃用限定位数的写法。 */
    public Column doubleType(String name, int precision) {
        return doubleType(name, precision, 2);
    }

    /** 显式生成 DOUBLE(M,D)。precision 为总位数，scale 为小数位数，新表优先用 {@link #doubleType(String)}。 */
    public Column doubleType(String name, int precision, int scale) {
        return floatingPoint(name, "double", precision, scale);
    }

    /** 校验 MySQL 8.4 的浮点数总位数与小数位数，保留显式的 0 位小数。 */
    private Column floatingPoint(String name, String type, int precision, int scale) {
        if (precision < 1 || precision > 255 || scale < 0 || scale > 30 || scale > precision) {
            throw new IllegalArgumentException(type + " 总位数须为 1 至 255，小数位数须为 0 至 30 且不大于总位数");
        }
        return column(name, type + "(" + precision + ", " + scale + ")");
    }

    /** DECIMAL(8, 2) 精确定点数，范围为 -999999.99 至 999999.99，适合金额。 */
    public Column decimal(String name) {
        return decimal(name, 8);
    }

    /** 指定总位数，省略小数位数时保留 2 位小数。 */
    public Column decimal(String name, int precision) {
        return decimal(name, precision, 2);
    }

    /** 精确定点数，precision 为总位数（1 至 65），scale 为小数位数（0 至 30 且不大于总位数）。 */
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

    /** YEAR，仅保存年份，支持 1901 至 2155 以及 0000。 */
    public Column year(String name) {
        return column(name, "year");
    }

    /** DATE，仅保存年月日，适合生日、业务日期等不需要时分秒的值。 */
    public Column date(String name) {
        return column(name, "date");
    }

    /** TIME，保存时分秒或时长，时长可以为负或超过 24 小时。 */
    public Column time(String name) {
        return time(name, 0);
    }

    /** 声明时间列，precision 为小数秒位数。 */
    public Column time(String name, int precision) {
        return temporal(name, "time", precision);
    }

    /** MySQL 下映射为 TIME，不保存原始时区偏移。 */
    public Column timeTz(String name) {
        return timeTz(name, 0);
    }

    /** 生成 TIME，precision 控制 0 至 6 位小数秒。需要保留时区时请另设字段。 */
    public Column timeTz(String name, int precision) {
        return time(name, precision);
    }

    /** DATETIME，保存日期和时间，不随 MySQL 会话时区自动换算。 */
    public Column dateTime(String name) {
        return dateTime(name, 0);
    }

    /** 声明日期时间列，precision 为小数秒位数。 */
    public Column dateTime(String name, int precision) {
        return temporal(name, "datetime", precision);
    }

    /** MySQL 下映射为 DATETIME，不保存原始时区偏移。 */
    public Column dateTimeTz(String name) {
        return dateTimeTz(name, 0);
    }

    /** 生成 DATETIME，precision 控制 0 至 6 位小数秒。需要保留时区时请另设字段。 */
    public Column dateTimeTz(String name, int precision) {
        return dateTime(name, precision);
    }

    /** TIMESTAMP，按会话时区与 UTC 互转，不保存原始时区偏移。 */
    public Column timestamp(String name) {
        return timestamp(name, 0);
    }

    /** 声明时间戳列，precision 为小数秒位数。 */
    public Column timestamp(String name, int precision) {
        return temporal(name, "timestamp", precision);
    }

    /** MySQL 下映射为 TIMESTAMP，不保存原始时区偏移。 */
    public Column timestampTz(String name) {
        return timestampTz(name, 0);
    }

    /** 生成 TIMESTAMP，precision 控制 0 至 6 位小数秒。需要保留时区时请另设字段。 */
    public Column timestampTz(String name, int precision) {
        return timestamp(name, precision);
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

    /** 与 timestamps() 相同，创建可空的 created_at 和 updated_at。 */
    public void nullableTimestamps() {
        nullableTimestamps(0);
    }

    /** 指定两个可空 TIMESTAMP 列的小数秒精度。 */
    public void nullableTimestamps(int precision) {
        timestamps(precision);
    }

    /** MySQL 下创建两个可空 TIMESTAMP 列，不保存原始时区偏移。 */
    public void timestampsTz() {
        timestampsTz(0);
    }

    /** 指定两个可空 TIMESTAMP 列的小数秒精度，沿用 MySQL 会话时区规则。 */
    public void timestampsTz(int precision) {
        timestamps(precision);
    }

    /** 添加可空 DATETIME 列 deleted_at，仅定义字段。数据操作 softDelete() 使用的是 deleted 标记。 */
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

    /** 声明默认的 deleted_at 软删除时间列，MySQL 不保留时区偏移。 */
    public Column softDeletesTz() {
        return softDeletesTz("deleted_at");
    }

    /** 指定软删除时间列名称，在 MySQL 下使用可空 DATETIME。 */
    public Column softDeletesTz(String name) {
        return softDeletesTz(name, 0);
    }

    /** 指定列名和小数秒精度，不会自动写入删除时间。 */
    public Column softDeletesTz(String name, int precision) {
        return softDeletes(name, precision);
    }

    /** JSON，保存并校验结构化文档。按路径频繁查询时需单独设计索引。 */
    public Column json(String name) {
        return column(name, "json");
    }

    /** MySQL 和 Hyperf 的 MySQL 方言都使用 JSON，不提供独立的 PostgreSQL JSONB 类型。 */
    public Column jsonb(String name) {
        return json(name);
    }

    /** VARCHAR(45)，存储 IPv4 或 IPv6 文本，地址合法性由调用方校验。 */
    public Column ipAddress(String name) {
        return string(name, 45);
    }

    /** VARCHAR(17)，适合以冒号分隔的六字节 MAC 地址。 */
    public Column macAddress(String name) {
        return string(name, 17);
    }

    /** GEOMETRY，通用几何对象，可存储点、线或面等不同类型。 */
    public Column geometry(String name) {
        return column(name, "geometry");
    }

    /** POINT，一个坐标点，适合标记设备位置。 */
    public Column point(String name) {
        return column(name, "point");
    }

    /** LINESTRING，由有序坐标点组成的折线，适合保存轨迹。 */
    public Column lineString(String name) {
        return column(name, "linestring");
    }

    /** POLYGON，由闭合边界定义的多边形区域。 */
    public Column polygon(String name) {
        return column(name, "polygon");
    }

    /** MULTIPOINT，多个离散坐标点的集合。 */
    public Column multiPoint(String name) {
        return column(name, "multipoint");
    }

    /** MULTILINESTRING，多条折线的集合。 */
    public Column multiLineString(String name) {
        return column(name, "multilinestring");
    }

    /** MULTIPOLYGON，多个多边形的集合，适合表示不连续区域。 */
    public Column multiPolygon(String name) {
        return column(name, "multipolygon");
    }

    /** GEOMETRYCOLLECTION，可同时容纳点、线、面等不同几何对象的集合。 */
    public Column geometryCollection(String name) {
        return column(name, "geometrycollection");
    }

    /** 限定 POINT 的空间参考系编号（SRID），写入的坐标须使用相同参考系。 */
    public Column point(String name, int srid) {
        if (srid < 0) {
            throw new IllegalArgumentException("SRID 不能为负数");
        }
        return column(name, "point srid " + srid);
    }

    /** 创建多态关联所需的类型列、普通无符号编号列和联合索引。 */
    public void morphs(String name) {
        morphs(name, null);
    }

    /** 为必填的多态关联指定联合索引名。 */
    public void morphs(String name, String indexName) {
        morphs(name, indexName, false);
    }

    /** 创建两个可空的多态关联列和联合索引。 */
    public void nullableMorphs(String name) {
        nullableMorphs(name, null);
    }

    /** 为可选的多态关联指定联合索引名。 */
    public void nullableMorphs(String name, String indexName) {
        morphs(name, indexName, true);
    }

    /** 按类型、编号顺序建立索引，编号取自关联对象，不自增。 */
    private void morphs(String name, String indexName, boolean nullable) {
        identifier(name);
        String type = name + "_type";
        String id = name + "_id";
        string(type).nullable(nullable);
        unsignedBigInteger(id).nullable(nullable);
        index(List.of(type, id), indexName);
    }

    /** 创建可空的 remember_token VARCHAR(100) 列，仅声明字段，不生成令牌。 */
    public Column rememberToken() {
        return string("remember_token", 100).nullable();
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

    /** 声明单列外键，按表名和列名自动生成约束名。 */
    public ForeignKey foreign(String column) {
        return foreign(List.of(column));
    }

    /** 声明指定约束名的单列外键。 */
    public ForeignKey foreign(String column, String name) {
        return foreign(List.of(column), name);
    }

    /** 声明组合外键，子表列与父表引用列按位置对应。 */
    public ForeignKey foreign(List<String> columns) {
        return foreign(columns, null);
    }

    /** 声明外键，使用 references(...).on(...) 指定父表列与表名。 */
    public ForeignKey foreign(List<String> columns, String name) {
        ForeignKey key = new ForeignKey(columns, keyName("foreign", name, columns));
        clauses.add(() -> creating ? key.toSql() : DSL.sql("add {0}", key.toSql()));
        return key;
    }

    /** 按约束名移除外键，不删除列和数据。 */
    public void dropForeign(String name) {
        alter(DSL.sql("drop foreign key {0}", identifier(name)));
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
            name = keyName(kind, name, columns);
            String keyword = kind.equals("index") ? kind : kind + " index";
            index = DSL.sql("{0} {1} ({2})", DSL.keyword(keyword), identifier(name), columnsSql);
        }
        clauses.add(() -> creating ? index : DSL.sql("add {0}", index));
    }

    /** 索引和外键共用 Hyperf 的命名规则，MySQL 名称最多 64 个字符。 */
    private String keyName(String kind, String name, List<String> columns) {
        if (name == null) {
            name = (table.last() + "_" + String.join("_", columns) + "_" + kind)
                    .toLowerCase(Locale.ROOT).replace('-', '_').replace('.', '_');
        }
        if (name.codePointCount(0, name.length()) > 64) {
            throw new IllegalArgumentException("MySQL 索引或约束名超过 64 个字符，请指定较短的名称");
        }
        return name;
    }

    /** 限定只能用于现有表的操作。 */
    private void alter(QueryPart clause) {
        if (creating) {
            throw new IllegalStateException("创建表时不能重命名或删除列和索引");
        }
        clauses.add(() -> clause);
    }

}
