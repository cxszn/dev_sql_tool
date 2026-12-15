package dev.sqltool;

import org.jooq.Name;
import org.jooq.QueryPart;
import org.jooq.impl.DSL;
import org.jooq.impl.QOM.ForeignKeyRule;

import java.util.List;
import java.util.Locale;

import static dev.sqltool.Schema.identifier;

/**
 * InnoDB 外键定义。父表须先创建，自引用除外。引用列应构成父表主键或唯一键，两端对应列须类型兼容。
 * 为已有表添加外键时，已有子记录也须满足该约束。
 */
public final class ForeignKey {

    private final Name name;
    private final Name[] columns;
    private List<Name> referencedColumns;
    private Name referencedTable;
    private ForeignKeyRule deleteRule;
    private ForeignKeyRule updateRule;

    /** 使用当前表的列和已经确定的约束名创建外键定义。 */
    ForeignKey(List<String> columns, String name) {
        if (columns.isEmpty()) {
            throw new IllegalArgumentException("外键至少需要一列");
        }
        this.name = identifier(name);
        this.columns = columns.stream().map(Schema::identifier).toArray(Name[]::new);
    }

    /** 指定父表中的一列。 */
    public ForeignKey references(String column) {
        return references(List.of(column));
    }

    /** 按子表外键列的顺序指定父表列，两端列数必须一致。 */
    public ForeignKey references(List<String> columns) {
        if (columns.size() != this.columns.length) {
            throw new IllegalArgumentException("外键列数与引用列数必须一致");
        }
        referencedColumns = columns.stream().map(Schema::identifier).toList();
        return this;
    }

    /** 指定当前数据库中被引用的父表。 */
    public ForeignKey on(String table) {
        referencedTable = identifier(table);
        return this;
    }

    /**
     * 指定父记录删除时的行为。cascade 同时删除关联子记录，set null 清空允许 NULL 的外键列。
     * restrict 和 no action 都会在仍有子记录引用时阻止删除。省略时使用 InnoDB 默认行为。
     */
    public ForeignKey onDelete(String action) {
        deleteRule = rule(action);
        return this;
    }

    /**
     * 指定父记录引用键更新时的行为。cascade 同步更新子记录的外键值，set null 要求外键列允许 NULL。
     * restrict 和 no action 都会在仍有子记录引用时阻止更新。省略时使用 InnoDB 默认行为。
     */
    public ForeignKey onUpdate(String action) {
        updateRule = rule(action);
        return this;
    }

    /** 生成可用于 CREATE TABLE 或 ALTER TABLE 的约束子句。 */
    QueryPart toSql() {
        if (referencedColumns == null || referencedTable == null) {
            throw new IllegalStateException("外键必须通过 references(...) 和 on(...) 指定引用列和表");
        }
        var constraint = DSL.constraint(name).foreignKey(columns).references(referencedTable, referencedColumns);
        if (deleteRule != null) {
            constraint = constraint.onDelete(deleteRule);
        }
        if (updateRule != null) {
            constraint = constraint.onUpdate(updateRule);
        }
        return constraint;
    }

    /** 将支持的动作转换成 jOOQ 枚举，拒绝 InnoDB 无法执行的 SET DEFAULT。 */
    private static ForeignKeyRule rule(String action) {
        return switch (action == null ? "" : action.strip().toLowerCase(Locale.ROOT)) {
            case "cascade" -> ForeignKeyRule.CASCADE;
            case "restrict" -> ForeignKeyRule.RESTRICT;
            case "set null" -> ForeignKeyRule.SET_NULL;
            case "no action" -> ForeignKeyRule.NO_ACTION;
            case "set default" -> throw new IllegalArgumentException("MySQL InnoDB 无法执行 SET DEFAULT 参照动作");
            default -> throw new IllegalArgumentException("外键动作必须为 CASCADE、RESTRICT、SET NULL 或 NO ACTION");
        };
    }

}
