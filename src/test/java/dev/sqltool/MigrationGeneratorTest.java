package dev.sqltool;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;

import static org.junit.jupiter.api.Assertions.*;

class MigrationGeneratorTest {

    @TempDir
    Path directory;

    /** 覆盖三种模板及显式表选项优先级。 */
    @Test
    void generatesCreateUpdateAndBlankTemplates() throws Exception {
        Path create = MigrationGenerator.generate(directory, new String[]{"gen:migration", "CreateDemoMetricsTable"});
        String source = Files.readString(create);
        assertTrue(create.getFileName().toString().matches("V[0-9]{8}0001__CreateDemoMetricsTable\\.java"));
        assertTrue(source.contains("package db.migration;"));
        assertTrue(source.contains("public void up()"));
        assertTrue(source.contains("schema.create(\"demo_metrics\""));
        assertTrue(source.contains("table.bigIncrements(\"id\")"));
        assertTrue(source.contains("table.datetimes()"));
        assertTrue(source.contains("public void down()"));
        assertTrue(source.contains("schema.dropIfExists(\"demo_metrics\")"));

        Path update = MigrationGenerator.generate(directory, new String[]{"gen:migration", "add_unit_to_demo_metrics_table"});
        source = Files.readString(update);
        assertEquals(2, source.lines().filter(line -> line.contains("schema.table(\"demo_metrics\"")).count());
        assertEquals(2, source.lines().filter(line -> line.contains("throw new UnsupportedOperationException")).count());

        Path explicit = MigrationGenerator.generate(directory,
                new String[]{"gen:migration", "create_demo_metrics", "--table=ExistingMetrics"});
        assertTrue(Files.readString(explicit).contains("schema.table(\"ExistingMetrics\""));
        Path explicitCreate = MigrationGenerator.generate(directory,
                new String[]{"gen:migration", "metrics", "--create=custom_metrics"});
        assertTrue(Files.readString(explicitCreate).contains("schema.create(\"custom_metrics\""));

        Path blank = MigrationGenerator.generate(directory, new String[]{"gen:migration", "seed_demo_metrics"});
        source = Files.readString(blank);
        assertFalse(source.contains("schema."));
        assertEquals(2, source.lines().filter(line -> line.contains("throw new UnsupportedOperationException")).count());
    }

    /** 版本序号覆盖业务子包，并保留原文件。 */
    @Test
    void continuesSequenceAcrossSubpackages() throws Exception {
        String day = LocalDate.now().format(DateTimeFormatter.BASIC_ISO_DATE);
        Path nested = Files.createDirectory(directory.resolve("demo"));
        Path existing = Files.writeString(nested.resolve("V" + day + "0008__SeedMetrics.java"), "original");
        Path generated = MigrationGenerator.generate(directory, new String[]{"gen:migration", "seed_metrics"});
        assertEquals(directory.resolve("V" + day + "0009__SeedMetrics.java"), generated);
        assertEquals("original", Files.readString(existing));
    }

    /** 在创建目录前拒绝越界路径、非法表名及互斥选项。 */
    @Test
    void rejectsUnsafeNamesAndConflictingOptions() {
        Path output = directory.resolve("migration");
        assertThrows(IllegalArgumentException.class,
                () -> MigrationGenerator.generate(output, new String[]{"gen:migration", "../escape"}));
        assertThrows(IllegalArgumentException.class,
                () -> MigrationGenerator.generate(output, new String[]{"gen:migration", "change", "--table=x\""}));
        assertThrows(IllegalArgumentException.class,
                () -> MigrationGenerator.generate(output, new String[]{"gen:migration", "change", "--table=a", "--create=b"}));
        assertFalse(Files.exists(output));
    }
}
