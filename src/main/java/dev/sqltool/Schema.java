package dev.sqltool;

import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Name;
import org.jooq.Query;
import org.jooq.impl.DSL;

import java.util.function.Consumer;

/** MySQL 表结构迁移入口。 */
public final class Schema {

    private final DSLContext dsl;
    private final Consumer<Query> emit;

    /** 使用给定的 jOOQ 上下文，将生成的 DDL 交给迁移运行器。 */
    Schema(DSLContext dsl, Consumer<Query> emit) {
        this.dsl = dsl;
        this.emit = emit;
    }

    /** 查询当前数据库中的实体表是否存在，需要可用的数据库连接。 */
    public boolean hasTable(String name) {
        return exists("TABLES", identifier(name),
                DSL.field(DSL.name("TABLE_TYPE"), String.class).eq("BASE TABLE"));
    }

    /** 查询当前数据库中的指定表和列是否存在，需要可用的数据库连接。 */
    public boolean hasColumn(String table, String column) {
        return exists("COLUMNS", identifier(table),
                DSL.field(DSL.name("COLUMN_NAME"), String.class).eq(identifier(column).last()));
    }

    /** 声明一张新表，使用项目的 InnoDB 和 utf8mb4 约定。 */
    public void create(String name, Consumer<Blueprint> define) {
        describe(name, define, true);
    }

    /** 对现有表声明一组结构变更，空变更不会生成 DDL。 */
    public void table(String name, Consumer<Blueprint> define) {
        describe(name, define, false);
    }

    /** 在当前数据库内重命名表。 */
    public void rename(String from, String to) {
        emit.accept(dsl.query("rename table {0} to {1}", identifier(from), identifier(to)));
    }

    /** 删除表及其数据。 */
    public void drop(String name) {
        emit.accept(dsl.dropTable(identifier(name)));
    }

    /** 仅在表存在时删除表及其数据。 */
    public void dropIfExists(String name) {
        emit.accept(dsl.dropTableIfExists(identifier(name)));
    }

    /** 将元数据查询限制在当前数据库和指定表名内。 */
    private boolean exists(String metadata, Name table, Condition condition) {
        return dsl.fetchExists(DSL.table(DSL.name("information_schema", metadata)),
                DSL.field(DSL.name("TABLE_SCHEMA"), String.class).eq(DSL.currentSchema()),
                DSL.field(DSL.name("TABLE_NAME"), String.class).eq(table.last()), condition);
    }

    /** 完成一次表结构声明后，再提交生成的 DDL。 */
    private void describe(String name, Consumer<Blueprint> define, boolean creating) {
        Name table = identifier(name);
        Blueprint blueprint = new Blueprint(table, creating);
        define.accept(blueprint);
        Query query = blueprint.toQuery(dsl);
        if (query != null) {
            emit.accept(query);
        }
    }

    /** 将一个非空名称作为单段 MySQL 标识符处理。 */
    static Name identifier(String name) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("表、列和索引名称不能为空");
        }
        return DSL.quotedName(name);
    }

}
