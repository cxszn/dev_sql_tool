package dev.sqltool;

import db.migration.demo.V202612140001__CreateMetricTemplate;
import db.migration.demo.V202612140002__SeedMetricTemplate;
import db.migration.demo.V202612150001__AddMetricUnit;
import db.migration.demo.V202612150002__UpdateMetricTemplate;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class DatabaseToolTest {

    /** 默认只显示帮助，未明确目标、参数错误时均不进入写入流程。 */
    @Test
    void requiresExplicitCommandAndTarget() throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var out = new PrintStream(bytes)) {
            DatabaseTool.run(new String[0], Map.of(), Path.of(""), out);
            assertTrue(bytes.toString().contains("preview"));
            for (String command : List.of("clean", "baseline", "migrate latest", "migrate", "status 1", "preview-down")) {
                assertThrows(IllegalArgumentException.class,
                        () -> DatabaseTool.run(command.split(" "), Map.of(), Path.of(""), out), command);
            }
        }
    }

    /** 示例在没有数据库连接时也能生成完整的建表、改表和增量数据语句。 */
    @Test
    void rendersExampleVersionsWithoutExecutingQueries() {
        List<Migration> steps = List.of(new V202612140001__CreateMetricTemplate(),
                new V202612140002__SeedMetricTemplate(), new V202612150001__AddMetricUnit(),
                new V202612150002__UpdateMetricTemplate());
        String create = steps.get(0).preview();
        assertTrue(create.contains("create table `demo_metric_template`"));
        assertTrue(create.contains("unique index `uk_tenant_code` (`tenant_id`, `code`)"), create);
        assertTrue(create.contains("index `idx_status` (`tenant_id`, `status`)"), create);
        assertEquals("drop table if exists `demo_metric_template`;\n", steps.get(0).preview(true));
        assertTrue(steps.get(2).preview(true).contains("drop column `precision_scale`, drop column `unit`"));
        assertThrows(UnsupportedOperationException.class, () -> steps.get(1).preview(true));
        assertTrue(steps.get(1).preview().contains("预期影响 3 行"));
        assertTrue(steps.get(2).preview().contains("alter table `demo_metric_template`"));
        String changes = steps.get(3).preview();
        assertTrue(changes.contains("humidity"));
        assertTrue(changes.contains("demo_metric"));
        assertTrue(changes.contains("1001"));
        assertFalse(changes.contains("1002"));
    }

    /** 不配置连接也能从 CLI 创建迁移，且文件位于业务工程的源码目录。 */
    @Test
    void generatesInProjectWithoutCredentials(@org.junit.jupiter.api.io.TempDir Path project) throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var out = new PrintStream(bytes)) {
            DatabaseTool.run(new String[]{"gen:migration", "create_tags_table"}, Map.of(), project, out);
        }
        assertTrue(bytes.toString().contains(project.resolve("src/main/java/db/migration").toString()));
        assertTrue(bytes.toString().contains("__CreateTagsTable.java"));
    }

    /** 动态判断必须明确拒绝静态预览，避免错误地走入其中一个分支。 */
    @Test
    void rejectsDynamicPreview() {
        Migration migration = new V1__Dynamic();
        var failure = assertThrows(IllegalStateException.class, migration::preview);
        assertTrue(failure.getMessage().contains("无法静态预览"));
    }

    static class V1__Dynamic extends Migration {
        /** 模拟需要连接的动态查询。 */
        @Override
        protected void up() {
            schema.hasTable("demo_metric_template");
        }
    }
}
