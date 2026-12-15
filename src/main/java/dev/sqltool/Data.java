package dev.sqltool;

import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.InsertSetMoreStep;
import org.jooq.Query;
import org.jooq.Record;
import org.jooq.Table;
import org.jooq.impl.DSL;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** 构建迁移中的数据变更语句。 */
public final class Data {

    private final DSLContext dsl;
    private final BiConsumer<Query, Integer> emit;

    /** 由迁移入口统一处理语句及其预期影响行数。 */
    Data(DSLContext dsl, BiConsumer<Query, Integer> emit) {
        this.dsl = dsl;
        this.emit = emit;
    }

    /** 选择本次操作的表。 */
    public TableData table(String name) {
        return new TableData(DSL.table(DSL.quotedName(name)), null, null);
    }

    /** 目标表、匹配条件及预期影响行数。 */
    public final class TableData {

        private final Table<Record> table;
        private final Condition condition;
        private final Integer expectedRows;

        /** 保留当前操作的条件与行数。 */
        private TableData(Table<Record> table, Condition condition, Integer expectedRows) {
            this.table = table;
            this.condition = condition;
            this.expectedRows = expectedRows;
        }

        /** 追加等值条件，空值匹配 SQL NULL。 */
        public TableData where(String column, Object value) {
            Field<Object> field = DSL.field(DSL.quotedName(column));
            return and(value == null ? field.isNull() : field.eq(DSL.val(value)));
        }

        /** 追加集合匹配条件，空集合匹配零行。 */
        public TableData whereIn(String column, Collection<?> values) {
            Field<Object> field = DSL.field(DSL.quotedName(column));
            return and(field.in(values.stream().map(DSL::val).toList()));
        }

        /** 指定当前操作预期影响的行数。 */
        public TableData expectRows(int rows) {
            if (rows < 0) {
                throw new IllegalArgumentException("预期影响行数不能小于零");
            }
            return new TableData(table, condition, rows);
        }

        /** 查询是否有数据满足明确指定的匹配条件。 */
        public boolean exists() {
            return dsl.fetchExists(dsl.selectOne().from(table).where(requiredCondition()));
        }

        /** 在一条语句中新增一行或多行，默认预期新增所提供的行数。 */
        @SafeVarargs
        public final void insert(Consumer<Row> first, Consumer<Row>... remaining) {
            if (condition != null) {
                throw new IllegalStateException("新增不能带匹配条件");
            }
            InsertSetMoreStep<Record> query = dsl.insertInto(table).set(values(first));
            for (Consumer<Row> row : remaining) {
                query = query.newRecord().set(values(row));
            }
            emit.accept(query, expectedRows == null ? remaining.length + 1 : expectedRows);
        }

        /** 更新匹配的数据，默认预期影响一行。 */
        public void update(Consumer<Row> row) {
            Condition where = requiredCondition();
            emit.accept(dsl.update(table).set(values(row)).where(where), expectedRows == null ? 1 : expectedRows);
        }

        /** 将匹配的数据标记为已删除。 */
        public void softDelete() {
            requiredCondition();
            where("deleted", false).update(row -> row.set("deleted", true));
        }

        /** 将匹配的数据恢复为未删除。 */
        public void restore() {
            requiredCondition();
            where("deleted", true).update(row -> row.set("deleted", false));
        }

        /** 物理删除匹配的数据，默认预期影响一行。 */
        public void delete() {
            emit.accept(dsl.deleteFrom(table).where(requiredCondition()), expectedRows == null ? 1 : expectedRows);
        }

        /** 与已有条件取交集。 */
        private TableData and(Condition next) {
            return new TableData(table, condition == null ? next : condition.and(next), expectedRows);
        }

        /** 写入前要求调用方明确给出匹配条件。 */
        private Condition requiredCondition() {
            if (condition == null) {
                throw new IllegalStateException("当前操作必须指定匹配条件");
            }
            return condition;
        }
    }

    /** 按书写顺序收集一行中的字段与绑定值。 */
    public static final class Row {

        private final Map<Field<?>, Object> values = new LinkedHashMap<>();

        /** 赋值给指定字段，允许写入 SQL NULL。 */
        public Row set(String column, Object value) {
            values.put(DSL.field(DSL.quotedName(column)), DSL.val(value));
            return this;
        }
    }

    /** 读取本次赋值，防止生成空字段列表。 */
    private static Map<Field<?>, Object> values(Consumer<Row> write) {
        Row row = new Row();
        write.accept(row);
        if (row.values.isEmpty()) {
            throw new IllegalArgumentException("必须指定至少一个字段值");
        }
        return row.values;
    }
}
