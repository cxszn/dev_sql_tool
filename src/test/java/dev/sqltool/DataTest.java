package dev.sqltool;

import org.jooq.Query;
import org.jooq.SQLDialect;
import org.jooq.exception.DetachedException;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DataTest {

    private final List<Mutation> mutations = new ArrayList<>();
    private final Data data = new Data(DSL.using(SQLDialect.MYSQL),
            (query, expected) -> mutations.add(new Mutation(query, expected)));

    /** 多行新增生成一条语句，并保留空值与预期行数。 */
    @Test
    void insertsRowsWithBoundValues() {
        data.table("demo_product").insert(row -> row.set("tenant_id", 1001L).set("description", null),
                row -> row.set("description", "A'B").set("tenant_id", 1002L));

        assertEquals(1, mutations.size());
        Mutation inserted = mutations.getFirst();
        assertEquals(2, inserted.expectedRows());
        assertEquals("insert into `demo_product` (`tenant_id`, `description`) values (?, ?), (?, ?)",
                inserted.query().getSQL());
        assertEquals(Arrays.asList(1001L, null, 1002L, "A'B"), inserted.query().getBindValues());
    }

    /** 更新组合租户、集合与空值过滤，并接受指定行数。 */
    @Test
    void combinesFiltersAndOverriddenExpectation() {
        data.table("demo_product").where("tenant_id", 1001L).whereIn("code", List.of("A", "B"))
                .where("description", null).expectRows(2).update(row -> row.set("status", 1));

        Mutation updated = mutations.getFirst();
        assertEquals(2, updated.expectedRows());
        assertTrue(updated.query().getSQL().contains("`tenant_id` = ? and `code` in (?, ?) and `description` is null"));
        assertEquals(List.of(1, 1001L, "A", "B"), updated.query().getBindValues());
    }

    /** 逻辑删和恢复都会检查原删除状态。 */
    @Test
    void changesOnlyTheOppositeDeletionState() {
        var row = data.table("demo_product").where("id", 7L);
        row.softDelete();
        row.restore();

        assertEquals(2, mutations.size());
        for (Mutation mutation : mutations) {
            assertEquals(1, mutation.expectedRows());
            assertTrue(mutation.query().getSQL().contains("set `deleted` = ? where (`id` = ? and `deleted` = ?)"));
        }
        assertEquals(List.of(true, 7L, false), mutations.getFirst().query().getBindValues());
        assertEquals(List.of(false, 7L, true), mutations.getLast().query().getBindValues());
    }

    /** 缺少调用方条件时拒绝修改或删除，已构建的分支不会污染原表选择。 */
    @Test
    void rejectsWritesWithoutCallerFilter() {
        var table = data.table("demo_product");
        var filtered = table.where("id", 7L);

        assertThrows(IllegalStateException.class, () -> table.update(row -> row.set("status", 1)));
        assertThrows(IllegalStateException.class, table::softDelete);
        assertThrows(IllegalStateException.class, table::restore);
        assertThrows(IllegalStateException.class, table.expectRows(0)::delete);
        assertThrows(IllegalStateException.class, () -> filtered.insert(row -> row.set("status", 1)));
        assertTrue(mutations.isEmpty());

        filtered.delete();
        Mutation deleted = mutations.getFirst();
        assertEquals(1, deleted.expectedRows());
        assertEquals("delete from `demo_product` where `id` = ?", deleted.query().getSQL());
        assertEquals(List.of(7L), deleted.query().getBindValues());
    }

    /** 空集合生成恒假条件，允许明确预期零行。 */
    @Test
    void matchesNoRowsForEmptyWhereIn() {
        data.table("demo_product").whereIn("id", List.of()).expectRows(0).delete();

        Mutation deleted = mutations.getFirst();
        assertEquals(0, deleted.expectedRows());
        assertEquals("delete from `demo_product` where false", deleted.query().getSQL());
    }

    /** 引号是标识符的一部分，不能更改语句结构。 */
    @Test
    void quotesIdentifiers() {
        data.table("table`name").where("column`name", 1).delete();

        assertEquals("delete from `table``name` where `column``name` = ?", mutations.getFirst().query().getSQL());
    }

    /** 存在性查询要求过滤条件，离线预览无法得出查询结果。 */
    @Test
    void requiresFilterAndConnectionForExists() {
        var table = data.table("demo_product");

        assertThrows(IllegalStateException.class, table::exists);
        assertThrows(DetachedException.class, table.where("id", 7L)::exists);
        assertTrue(mutations.isEmpty());
    }

    private record Mutation(Query query, int expectedRows) {
    }
}
