package dev.sqltool;

import org.jooq.Name;
import org.jooq.QueryPart;
import org.jooq.impl.DSL;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/** MySQL 列的完整定义，默认要求非空。 */
public final class Column {

    private static final Set<String> INTEGER_TYPES = Set.of("tinyint", "smallint", "mediumint", "int", "bigint");
    private static final Set<Class<?>> LITERAL_TYPES = Set.of(String.class, Boolean.class, Byte.class,
            Short.class, Integer.class, Long.class, Float.class, Double.class, BigDecimal.class, BigInteger.class,
            LocalDate.class, LocalTime.class, LocalDateTime.class);

    private final Name name;
    private final String type;
    private final boolean creating;
    private final Blueprint table;
    private boolean unsigned;
    private QueryPart values;
    private Name charset;
    private Name collation;
    private QueryPart position;
    private boolean nullable;
    private boolean changed;
    private boolean identity;
    private boolean primary;
    private boolean updateTimestamp;
    private QueryPart defaultValue;
    private String comment;

    /** 使用定义器提供的 MySQL 类型和建表模式初始化列。 */
    Column(Name name, String type, boolean creating, Blueprint table) {
        this.name = name;
        this.type = type;
        this.creating = creating;
        this.table = table;
    }

    /** 允许列存储 NULL。 */
    public Column nullable() {
        return nullable(true);
    }

    /** 指定是否允许 NULL，可覆盖公共字段的默认设置。 */
    public Column nullable(boolean allowed) {
        nullable = allowed;
        return this;
    }

    /** 将整数或定点数声明为无符号。 */
    public Column unsigned() {
        if (!INTEGER_TYPES.contains(type) && !type.startsWith("decimal(")) {
            throw new IllegalStateException("unsigned() 仅适用于整数或定点数");
        }
        unsigned = true;
        return this;
    }

    /** 声明枚举值，通过 jOOQ 对每个选项进行转义。 */
    Column allowedValues(List<String> allowed) {
        values = DSL.list(allowed.stream().map(DSL::inline).toList());
        return this;
    }

    /** 设置列字符集。 */
    public Column charset(String value) {
        charset = Schema.identifier(value);
        return this;
    }

    /** 设置列排序规则。 */
    public Column collation(String value) {
        collation = Schema.identifier(value);
        return this;
    }

    /** 将新增或修改的列置于表首。 */
    public Column first() {
        return position(DSL.keyword("first"));
    }

    /** 将新增或修改的列放在指定列之后。 */
    public Column after(String column) {
        return position(DSL.sql("after {0}", Schema.identifier(column)));
    }

    /** 仅改表支持指定列位置。 */
    private Column position(QueryPart value) {
        if (creating) {
            throw new IllegalStateException("first() 和 after() 只适用于改表");
        }
        position = value;
        return this;
    }

    /** 添加单列普通索引，使用自动名称。 */
    public Column index() {
        return index(null);
    }

    /** 添加命名普通索引。 */
    public Column index(String indexName) {
        table.index(List.of(name.last()), indexName);
        return this;
    }

    /** 添加单列唯一索引，使用自动名称。 */
    public Column unique() {
        return unique(null);
    }

    /** 添加命名唯一索引。 */
    public Column unique(String indexName) {
        table.unique(List.of(name.last()), indexName);
        return this;
    }

    /** 将本列声明为主键。 */
    public Column primary() {
        primary = true;
        return this;
    }

    /** 添加单列全文索引。 */
    public Column fullText() {
        table.fullText(List.of(name.last()), null);
        return this;
    }

    /** 使用数据库当前时间为默认值，与本列的小数秒精度一致。 */
    public Column useCurrent() {
        if (!type.startsWith("datetime") && !type.startsWith("timestamp")) {
            throw new IllegalStateException("useCurrent() 仅适用于 dateTime 或 timestamp");
        }
        int precision = type.indexOf('(');
        return defaultExpression(DSL.sql("current_timestamp" + (precision < 0 ? "" : type.substring(precision))));
    }

    /** 设置列默认字面值，支持字符串、布尔、数值、本地日期时间和 null。 */
    public Column defaultValue(Object value) {
        if (value != null && !LITERAL_TYPES.contains(value.getClass())) {
            throw new IllegalArgumentException("不支持此列默认值类型：" + value.getClass().getSimpleName());
        }
        QueryPart literal = DSL.inline(value);
        // MySQL 要求 JSON 的非空默认值采用带括号的表达式。
        return defaultExpression(value != null && type.equals("json") ? DSL.sql("({0})", literal) : literal);
    }

    /** 设置列注释，传入空字符串可以清空已有注释。 */
    public Column comment(String text) {
        comment = Objects.requireNonNull(text, "列注释不能为空值");
        return this;
    }

    /** 修改已有列。MySQL 会替换完整定义，调用方须重新声明要保留的属性。 */
    public Column change() {
        if (creating) {
            throw new IllegalStateException("change() 只适用于现有表");
        }
        changed = true;
        return this;
    }

    /** 将整数列声明为自增列，新增列时同时设置主键。 */
    public Column autoIncrement() {
        if (!INTEGER_TYPES.contains(type)) {
            throw new IllegalStateException("autoIncrement() 仅适用于整数列");
        }
        identity = true;
        return this;
    }

    /** 让更新时间列在记录变化时采用当前时间。 */
    Column updateTimestamp() {
        updateTimestamp = true;
        return this;
    }

    /** 应用公共字段定义使用的内置默认表达式。 */
    Column defaultExpression(QueryPart expression) {
        defaultValue = expression;
        return this;
    }

    /** 生成完整列定义，并在改表时包含增加或修改子句。 */
    QueryPart toSql() {
        QueryPart sqlType = values == null ? DSL.sql(type) : DSL.sql("enum({0})", values);
        if (unsigned) {
            sqlType = DSL.sql("{0} unsigned", sqlType);
        }
        if (charset != null) {
            sqlType = DSL.sql("{0} character set {1}", sqlType, charset);
        }
        if (collation != null) {
            sqlType = DSL.sql("{0} collate {1}", sqlType, collation);
        }
        QueryPart definition = DSL.sql("{0} {1} {2}", name, sqlType, DSL.keyword(nullable ? "null" : "not null"));
        if (defaultValue != null) {
            definition = DSL.sql("{0} default {1}", definition, defaultValue);
        }
        if (identity) {
            definition = DSL.sql("{0} auto_increment", definition);
        }
        if (primary || identity && !changed) {
            definition = DSL.sql("{0} primary key", definition);
        }
        if (updateTimestamp) {
            definition = DSL.sql("{0} on update current_timestamp", definition);
        }
        if (comment != null) {
            definition = DSL.sql("{0} comment {1}", definition, DSL.inline(comment));
        }
        if (position != null) {
            definition = DSL.sql("{0} {1}", definition, position);
        }
        return creating ? definition : DSL.sql(changed ? "modify column {0}" : "add column {0}", definition);
    }

}
