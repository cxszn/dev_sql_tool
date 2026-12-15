package dev.sqltool;

import org.jooq.DSLContext;
import org.jooq.Query;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ForeignKeyTest {

    private final DSLContext mysql = DSL.using(SQLDialect.MYSQL);
    private final List<Query> queries = new ArrayList<>();
    private final Schema schema = new Schema(mysql, queries::add);

    /** 建表时使用默认约束名，并生成父记录删除时的级联动作。 */
    @Test
    void createsCascadeForeignKey() {
        schema.create("posts", table -> {
            table.unsignedBigInteger("user_id");
            table.foreign("user_id").references("id").on("users").onDelete(" CASCADE ");
        });

        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.contains("constraint `posts_user_id_foreign` foreign key (`user_id`)"
                + " references `users` (`id`) on delete cascade"), sql);
    }

    /** 改表时按指定顺序保留复合外键列，引用名称中的反引号和点按标识符处理。 */
    @Test
    void addsCompositeForeignKeyWithQuotedNames() {
        schema.table("posts", table -> table.foreign(List.of("tenant_id", "owner`id"), "fk`owner")
                .references(List.of("tenant_id", "id")).on("user.directory")
                .onDelete("set null").onUpdate("restrict"));

        String sql = mysql.renderInlined(queries.getFirst());
        assertTrue(sql.startsWith("alter table `posts` add constraint `fk``owner`"
                + " foreign key (`tenant_id`, `owner``id`) references `user.directory` (`tenant_id`, `id`)"), sql);
        assertTrue(sql.contains("on delete set null"), sql);
        assertTrue(sql.contains("on update restrict"), sql);
    }

    /** 显式的 NO ACTION 和 RESTRICT 可以用于删除策略。 */
    @Test
    void rendersNonCascadingDeleteActions() {
        for (String action : List.of("no action", "restrict")) {
            schema.table("posts", table -> table.foreign("user_id", "fk_posts_user")
                    .references("id").on("users").onDelete(action));
            String sql = mysql.renderInlined(queries.getLast());
            assertTrue(sql.endsWith("on delete " + action), sql);
        }
    }

    /** 无效动作、缺失的引用和不匹配的列数会在提交 DDL 前被拒绝。 */
    @Test
    void rejectsInvalidForeignKeysBeforeEmittingDdl() {
        var unsupported = assertThrows(IllegalArgumentException.class, () -> schema.table("posts",
                table -> table.foreign("user_id").references("id").on("users").onDelete("SET DEFAULT")));
        assertTrue(unsupported.getMessage().contains("MySQL InnoDB 无法执行 SET DEFAULT 参照动作"));
        assertThrows(IllegalArgumentException.class, () -> schema.table("posts",
                table -> table.foreign("user_id").references("id").on("users").onUpdate("set default")));
        assertThrows(IllegalArgumentException.class, () -> schema.table("posts",
                table -> table.foreign("user_id").references("id").on("users").onDelete("delete")));
        assertThrows(IllegalStateException.class, () -> schema.table("posts", table -> table.foreign("user_id")));
        assertThrows(IllegalArgumentException.class, () -> schema.table("posts",
                table -> table.foreign(List.of("tenant_id", "user_id"), "fk_posts_user").references("id").on("users")));
        assertTrue(queries.isEmpty());
    }

}
