package dev.sqltool;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class SchemaExporterTest {

    @TempDir
    Path output;

    /** 防止注释破坏表格或注入 HTML，保留换行及空值含义。 */
    @Test
    void escapesMarkdownCells() {
        assertEquals("a&#124;b&#92;c&lt;br&gt;&amp;&#96;&#42;_<br>下一行",
                SchemaExporter.cell("a|b\\c<br>&`*_\r\n下一行"));
        assertEquals("—", SchemaExporter.cell(null));
        assertEquals("", SchemaExporter.cell(""));
    }

    /** 仅允许安全文件名，目录使用模块前缀。 */
    @Test
    void groupsTablesAndRejectsUnsafePaths() throws IOException {
        assertEquals(output.resolve("demo/demo_device.md"), SchemaExporter.tablePath(output, "demo_device"));
        assertEquals(output.resolve("设备/设备.md"), SchemaExporter.tablePath(output, "设备"));
        for (String name : List.of("../demo_device", "demo/device", "demo\\device", "demo:device", "CON", "con_device", "")) {
            assertThrows(IOException.class, () -> SchemaExporter.tablePath(output, name), name);
        }
    }

    /** 从 JDBC 元数据导出列、组合索引和约束状态，同时保留无关文件。 */
    @Test
    void exportsSchemaWithoutReadingBusinessRows() throws Exception {
        Files.writeString(output.resolve("keep.txt"), "保留");
        List<String> queries = new ArrayList<>();
        List<List<Map<String, String>>> results = List.of(
                List.of(row("TABLE_NAME", "demo_device", "TABLE_COMMENT", "设备|说明\n第二行",
                        "ENGINE", "InnoDB", "TABLE_COLLATION", "utf8mb4_0900_ai_ci")),
                List.of(row("ORDINAL_POSITION", "1", "COLUMN_NAME", "id", "COLUMN_TYPE", "bigint unsigned",
                                "IS_NULLABLE", "NO", "EXTRA", "auto_increment", "COLUMN_COMMENT", "主键"),
                        row("ORDINAL_POSITION", "2", "COLUMN_NAME", "name", "COLUMN_TYPE", "varchar(40)",
                                "IS_NULLABLE", "YES", "COLUMN_DEFAULT", "", "CHARACTER_SET_NAME", "utf8mb4",
                                "COLLATION_NAME", "utf8mb4_0900_ai_ci")),
                List.of(row("INDEX_NAME", "PRIMARY", "NON_UNIQUE", "0", "COLUMN_NAME", "id",
                                "INDEX_TYPE", "BTREE", "IS_VISIBLE", "YES", "COLLATION", "A"),
                        row("INDEX_NAME", "uk_name_id", "NON_UNIQUE", "0", "COLUMN_NAME", "name",
                                "INDEX_TYPE", "BTREE", "IS_VISIBLE", "YES", "SUB_PART", "10", "COLLATION", "A"),
                        row("INDEX_NAME", "uk_name_id", "NON_UNIQUE", "0", "COLUMN_NAME", "id",
                                "INDEX_TYPE", "BTREE", "IS_VISIBLE", "YES", "COLLATION", "D")),
                List.of(),
                List.of(row("CONSTRAINT_NAME", "ck_id", "CHECK_CLAUSE", "id > 0", "ENFORCED", "YES")));
        AtomicInteger queryNumber = new AtomicInteger();
        Connection connection = proxy(Connection.class, (object, method, args) -> switch (method.getName()) {
            case "getCatalog" -> "current_database";
            case "prepareStatement" -> {
                queries.add((String) args[0]);
                List<Map<String, String>> records = results.get(queryNumber.getAndIncrement());
                yield proxy(PreparedStatement.class, (statement, action, parameters) -> switch (action.getName()) {
                    case "setString" -> {
                        assertEquals((int) parameters[0] == 1 ? "current_database" : "demo_device", parameters[1]);
                        yield null;
                    }
                    case "executeQuery" -> {
                        AtomicInteger cursor = new AtomicInteger(-1);
                        yield proxy(ResultSet.class, (resultSet, read, fields) -> switch (read.getName()) {
                            case "next" -> cursor.incrementAndGet() < records.size();
                            case "getString" -> records.get(cursor.get()).get((String) fields[0]);
                            case "getInt" -> Integer.parseInt(records.get(cursor.get()).get((String) fields[0]));
                            case "close" -> null;
                            default -> throw new UnsupportedOperationException(read.getName());
                        });
                    }
                    case "close" -> null;
                    default -> throw new UnsupportedOperationException(action.getName());
                });
            }
            default -> throw new UnsupportedOperationException(method.getName());
        });

        assertEquals(1, SchemaExporter.export(connection, output));
        String document = Files.readString(output.resolve("demo/demo_device.md"));
        assertTrue(document.contains("设备&#124;说明<br>第二行"));
        assertTrue(document.contains("|bigint unsigned|"));
        assertTrue(document.contains("|varchar(40)|utf8mb4|utf8mb4_0900_ai_ci|YES|''|"));
        assertTrue(document.contains("|PRIMARY|主键|&#96;id&#96; ASC|"));
        assertTrue(document.contains("|uk_name_id|唯一|&#96;name&#96;(10) ASC, &#96;id&#96; DESC|"));
        assertTrue(document.contains("|ck_id|id &gt; 0|YES|"));
        assertEquals("保留", Files.readString(output.resolve("keep.txt")));
        assertEquals(5, queryNumber.get());
        assertTrue(queries.stream().allMatch(sql -> sql.contains("information_schema.") && sql.contains("TABLE_SCHEMA = ?")));
        assertTrue(queries.getFirst().contains("TABLE_NAME <> 'flyway_schema_history'"));
        assertTrue(queries.getFirst().contains("TABLE_TYPE = 'BASE TABLE'"));
    }

    /** 未选择库时应明确失败，不能读取其它库。 */
    @Test
    void rejectsConnectionWithoutCurrentDatabase() {
        Connection connection = proxy(Connection.class, (object, method, args) -> {
            assertEquals("getCatalog", method.getName());
            return null;
        });
        assertThrows(SQLException.class, () -> SchemaExporter.export(connection, output));
    }

    /** 构造仅用于测试的 JDBC 行。 */
    private static Map<String, String> row(String... entries) {
        Map<String, String> row = new LinkedHashMap<>();
        for (int i = 0; i < entries.length; i += 2) {
            row.put(entries[i], entries[i + 1]);
        }
        return row;
    }

    /** 创建可追踪方法调用的 JDBC 测试替身。 */
    private static <T> T proxy(Class<T> type, InvocationHandler handler) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type}, handler));
    }
}
