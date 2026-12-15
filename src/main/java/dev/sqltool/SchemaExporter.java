package dev.sqltool;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** 当前 MySQL 数据库的只读结构文档导出。 */
final class SchemaExporter {

    /** 将当前库的业务表结构按模块写入 Markdown，返回实际导出的表数。 */
    static int export(Connection connection, Path output) throws SQLException, IOException {
        String schema = connection.getCatalog();
        if (schema == null || schema.isBlank()) {
            throw new SQLException("连接未选择数据库");
        }
        List<String[]> tables = new ArrayList<>();
        try (PreparedStatement statement = connection.prepareStatement("""
                SELECT TABLE_NAME, TABLE_COMMENT, ENGINE, TABLE_COLLATION
                FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
                  AND TABLE_NAME <> 'flyway_schema_history'
                ORDER BY TABLE_NAME
                """)) {
            statement.setString(1, schema);
            try (ResultSet rows = statement.executeQuery()) {
                while (rows.next()) {
                    tables.add(new String[]{rows.getString("TABLE_NAME"), rows.getString("TABLE_COMMENT"),
                            rows.getString("ENGINE"), rows.getString("TABLE_COLLATION")});
                }
            }
        }
        // 写入前检查所有表名，避免因后续不安全的名称留下部分导出。
        for (String[] table : tables) {
            tablePath(output, table[0]);
        }
        for (String[] table : tables) {
            Path file = tablePath(output, table[0]);
            Files.createDirectories(file.getParent());
            if (Files.isSymbolicLink(file.getParent())) {
                throw new IOException("模块目录不能是符号链接：" + file.getParent());
            }
            StringBuilder document = new StringBuilder("# ").append(cell(table[0])).append("\n\n");
            document.append("|表注释|存储引擎|表排序规则|\n|---|---|---|\n");
            appendRow(document, table[1], table[2], table[3]);
            document.append("\n## 列\n\n|顺序|名称|类型（含长度）|字符集|排序规则|可空|默认值|额外属性|生成表达式|注释|\n")
                    .append("|---|---|---|---|---|---|---|---|---|---|\n");
            try (PreparedStatement statement = connection.prepareStatement("""
                    SELECT ORDINAL_POSITION, COLUMN_NAME, COLUMN_TYPE, CHARACTER_SET_NAME,
                           COLLATION_NAME, IS_NULLABLE, COLUMN_DEFAULT, EXTRA,
                           GENERATION_EXPRESSION, COLUMN_COMMENT
                    FROM information_schema.COLUMNS
                    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION
                    """)) {
                statement.setString(1, schema);
                statement.setString(2, table[0]);
                try (ResultSet rows = statement.executeQuery()) {
                    while (rows.next()) {
                        String defaultValue = rows.getString("COLUMN_DEFAULT");
                        appendRow(document, rows.getString("ORDINAL_POSITION"), rows.getString("COLUMN_NAME"),
                                rows.getString("COLUMN_TYPE"), rows.getString("CHARACTER_SET_NAME"),
                                rows.getString("COLLATION_NAME"), rows.getString("IS_NULLABLE"),
                                defaultValue == null ? "未声明或 NULL" : defaultValue.isEmpty() ? "''" : defaultValue,
                                rows.getString("EXTRA"), rows.getString("GENERATION_EXPRESSION"),
                                rows.getString("COLUMN_COMMENT"));
                    }
                }
            }
            appendIndexes(connection, schema, table[0], document);
            appendConstraints(connection, schema, table[0], document);
            document.append("\n普通索引不保证唯一性。仅列出实际存在的数据库约束。\n")
                    .append("DEFAULT_GENERATED 表示表达式默认值。元数据无法区分未声明默认值和显式 NULL。\n");
            try (var writer = Files.newBufferedWriter(file, StandardCharsets.UTF_8,
                    StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING,
                    StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS)) {
                writer.append(document);
            }
        }
        return tables.size();
    }

    /** 按索引中的列顺序聚合主键、唯一索引及普通索引。 */
    private static void appendIndexes(Connection connection, String schema, String table,
                                      StringBuilder document) throws SQLException {
        Map<String, String[]> indexes = new LinkedHashMap<>();
        try (PreparedStatement statement = connection.prepareStatement("""
                SELECT INDEX_NAME, NON_UNIQUE, INDEX_TYPE, COLUMN_NAME, EXPRESSION,
                       SUB_PART, COLLATION, IS_VISIBLE, INDEX_COMMENT
                FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
                ORDER BY CASE WHEN INDEX_NAME = 'PRIMARY' THEN 0 ELSE 1 END, INDEX_NAME, SEQ_IN_INDEX
                """)) {
            statement.setString(1, schema);
            statement.setString(2, table);
            try (ResultSet rows = statement.executeQuery()) {
                while (rows.next()) {
                    String name = rows.getString("INDEX_NAME");
                    String kind = "PRIMARY".equals(name) ? "主键" : rows.getInt("NON_UNIQUE") == 0 ? "唯一" : "普通";
                    String[] index = indexes.get(name);
                    if (index == null) {
                        index = new String[]{name, kind, "", rows.getString("INDEX_TYPE"),
                                rows.getString("IS_VISIBLE"), rows.getString("INDEX_COMMENT")};
                        indexes.put(name, index);
                    }
                    String column = rows.getString("COLUMN_NAME");
                    String expression = rows.getString("EXPRESSION");
                    String part = column == null ? "(" + expression + ")" : "`" + column.replace("`", "``") + "`";
                    String prefix = rows.getString("SUB_PART");
                    if (prefix != null) {
                        part += "(" + prefix + ")";
                    }
                    String order = rows.getString("COLLATION");
                    part += "D".equals(order) ? " DESC" : "A".equals(order) ? " ASC" : "";
                    index[2] += (index[2].isEmpty() ? "" : ", ") + part;
                }
            }
        }
        document.append("\n## 索引\n\n|名称|约束类型|列或表达式（按顺序）|索引类型|可见|注释|\n|---|---|---|---|---|---|\n");
        for (String[] index : indexes.values()) {
            appendRow(document, index);
        }
        if (indexes.isEmpty()) {
            document.append("|无||||||\n");
        }
    }

    /** 展示实际外键和 CHECK 约束，不把业务字段关系描述为数据库约束。 */
    private static void appendConstraints(Connection connection, String schema, String table,
                                          StringBuilder document) throws SQLException {
        document.append("\n## 实际外键\n\n|名称|本表列 → 引用库.表.列（按顺序）|更新规则|删除规则|\n|---|---|---|---|\n");
        Map<String, String[]> foreignKeys = new LinkedHashMap<>();
        try (PreparedStatement statement = connection.prepareStatement("""
                SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA,
                       k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.UPDATE_RULE, r.DELETE_RULE
                FROM information_schema.KEY_COLUMN_USAGE k
                JOIN information_schema.REFERENTIAL_CONSTRAINTS r
                  ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME
                 AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
                WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
                ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION
                """)) {
            statement.setString(1, schema);
            statement.setString(2, table);
            try (ResultSet rows = statement.executeQuery()) {
                while (rows.next()) {
                    String name = rows.getString("CONSTRAINT_NAME");
                    String[] key = foreignKeys.get(name);
                    if (key == null) {
                        key = new String[]{name, "", rows.getString("UPDATE_RULE"), rows.getString("DELETE_RULE")};
                        foreignKeys.put(name, key);
                    }
                    key[1] += (key[1].isEmpty() ? "" : ", ") + rows.getString("COLUMN_NAME") + " → "
                            + rows.getString("REFERENCED_TABLE_SCHEMA") + "." + rows.getString("REFERENCED_TABLE_NAME")
                            + "." + rows.getString("REFERENCED_COLUMN_NAME");
                }
            }
        }
        for (String[] key : foreignKeys.values()) {
            appendRow(document, key);
        }
        if (foreignKeys.isEmpty()) {
            document.append("|无||||\n");
        }
        document.append("\n## CHECK 约束\n\n|名称|表达式|强制执行|\n|---|---|---|\n");
        int checks = 0;
        try (PreparedStatement statement = connection.prepareStatement("""
                SELECT t.CONSTRAINT_NAME, c.CHECK_CLAUSE, t.ENFORCED
                FROM information_schema.TABLE_CONSTRAINTS t
                JOIN information_schema.CHECK_CONSTRAINTS c
                  ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME
                WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ? AND t.CONSTRAINT_TYPE = 'CHECK'
                ORDER BY t.CONSTRAINT_NAME
                """)) {
            statement.setString(1, schema);
            statement.setString(2, table);
            try (ResultSet rows = statement.executeQuery()) {
                while (rows.next()) {
                    appendRow(document, rows.getString("CONSTRAINT_NAME"), rows.getString("CHECK_CLAUSE"),
                            rows.getString("ENFORCED"));
                    checks++;
                }
            }
        }
        if (checks == 0) {
            document.append("|无|||\n");
        }
    }

    /** 验证表名可直接作为跨平台文件名，并按首个下划线前缀定位模块目录。 */
    static Path tablePath(Path output, String table) throws IOException {
        if (!table.matches("[\\p{L}\\p{N}_$-]+")) {
            throw new IOException("表名不能安全用作文件名：" + table);
        }
        int separator = table.indexOf('_');
        String module = separator > 0 ? table.substring(0, separator) : table;
        if (table.toUpperCase(Locale.ROOT).matches("CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]")
                || module.toUpperCase(Locale.ROOT).matches("CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]")) {
            throw new IOException("表名或模块前缀是系统保留名称：" + table);
        }
        return output.toAbsolutePath().normalize().resolve(module).resolve(table + ".md");
    }

    /** 转义 Markdown 表格和 HTML，保留注释中的换行。 */
    static String cell(String value) {
        if (value == null) {
            return "—";
        }
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\\", "&#92;").replace("|", "&#124;").replace("`", "&#96;")
                .replace("*", "&#42;").replace("\r\n", "<br>")
                .replace("\r", "<br>").replace("\n", "<br>");
    }

    /** 写入一行已转义的 Markdown 单元格。 */
    private static void appendRow(StringBuilder document, String... values) {
        document.append('|');
        for (String value : values) {
            document.append(cell(value)).append('|');
        }
        document.append('\n');
    }
}
