package dev.sqltool;

import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;
import org.jooq.DSLContext;
import org.jooq.Query;
import org.jooq.SQLDialect;
import org.jooq.conf.ParamType;
import org.jooq.exception.DetachedException;
import org.jooq.impl.DSL;

import java.util.List;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** 每个 V版本__说明 类只声明一次变更。执行和预览共用同一份声明。 */
public abstract class Migration extends BaseJavaMigration {

    protected Schema schema;
    protected Data data;

    /** 按声明顺序组合列名，用于联合索引、复合主键和批量删除列。 */
    protected static List<String> columns(String... names) {
        return List.of(names);
    }

    /** 定义本次变更。只通过 schema、data 操作，预览也会运行这个方法。 */
    protected abstract void up();

    /** 描述反向操作，仅供 preview-down 渲染，Flyway 正向迁移不会调用。 */
    protected void down() {
        throw new UnsupportedOperationException("版本 " + getVersion() + " 未定义 down()");
    }

    /** 使用 Flyway 管理的连接执行，数据影响行数不符时中止本次迁移。 */
    @Override
    public final void migrate(Context context) {
        run(DSL.using(context.getConnection(), SQLDialect.MYSQL), Query::execute, (query, expected) -> {
            int actual = query.execute();
            if (actual != expected) {
                throw new IllegalStateException("版本 " + getVersion() + " 预期影响 " + expected + " 行，实际 " + actual + " 行");
            }
        }, this::up);
    }

    /** 仅渲染 SQL，不向迁移类提供数据库连接。 */
    final String preview() {
        return preview(false);
    }

    /** 渲染指定方向的 SQL，不写入数据库和迁移历史。 */
    final String preview(boolean reverse) {
        StringBuilder sql = new StringBuilder();
        Consumer<Query> render = query -> sql.append(query.getSQL(ParamType.INLINED)).append(";\n");
        try {
            run(DSL.using(SQLDialect.MYSQL), render, (query, expected) -> {
                sql.append("-- 预期影响 ").append(expected).append(" 行\n");
                render.accept(query);
            }, reverse ? this::down : this::up);
        } catch (DetachedException e) {
            throw new IllegalStateException("版本 " + getVersion() + " 依赖实时查询，无法静态预览，请在隔离库验证", e);
        }
        return sql.toString();
    }

    /** 将同一套构建器绑定到本次的执行或渲染方式。 */
    private void run(DSLContext dsl, Consumer<Query> ddl, BiConsumer<Query, Integer> dml, Runnable direction) {
        schema = new Schema(dsl, ddl);
        data = new Data(dsl, dml);
        direction.run();
    }
}
