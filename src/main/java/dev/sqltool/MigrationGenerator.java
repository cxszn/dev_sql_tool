package dev.sqltool;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.regex.Pattern;

import static java.nio.file.StandardOpenOption.CREATE_NEW;

final class MigrationGenerator {

    private static final Pattern CREATE_TABLE = Pattern.compile("^create_(\\w+?)(?:_table)?$");
    private static final Pattern CHANGE_TABLE = Pattern.compile("_(?:to|from|in)_(\\w+?)(?:_table)?$");

    /** 根据名称或显式表选项生成一个 Flyway Java 迁移文件。 */
    static Path generate(Path directory, String[] args) throws IOException {
        if (args.length < 2 || args.length > 3 || !args[1].matches("[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*")) {
            throw new IllegalArgumentException("用法：gen:migration <英文迁移名> [--create=表名|--table=表名]");
        }
        String name = args[1].replaceAll("([A-Z])([A-Z][a-z])", "$1_$2")
                .replaceAll("([a-z0-9])([A-Z])", "$1_$2").toLowerCase(Locale.ROOT);
        String table = null;
        boolean create = false;
        if (args.length == 3) {
            String option = args[2];
            if (!option.matches("--(?:create|table)=[A-Za-z0-9_]{1,64}")) {
                throw new IllegalArgumentException("请用 --create=表名 或 --table=表名，表名须为 1 至 64 位英文字母、数字或下划线");
            }
            create = option.startsWith("--create=");
            table = option.substring(option.indexOf('=') + 1);
        } else {
            var createTable = CREATE_TABLE.matcher(name);
            var changeTable = CHANGE_TABLE.matcher(name);
            if (createTable.matches()) {
                create = true;
                table = createTable.group(1);
            } else if (changeTable.find()) {
                table = changeTable.group(1);
            }
            if (table != null && table.length() > 64) {
                throw new IllegalArgumentException("推断出的表名超过 64 位，请显式指定表名");
            }
        }

        Files.createDirectories(directory);
        String day = LocalDate.now().format(DateTimeFormatter.BASIC_ISO_DATE);
        Pattern today = Pattern.compile("V" + day + "([0-9]{4})__.+\\.java");
        int sequence;
        try (var paths = Files.find(directory, Integer.MAX_VALUE, (path, attributes) -> attributes.isRegularFile())) {
            sequence = paths.map(path -> today.matcher(path.getFileName().toString()))
                    .filter(matcher -> matcher.matches())
                    .mapToInt(matcher -> Integer.parseInt(matcher.group(1)))
                    .max().orElse(0) + 1;
        }
        if (sequence > 9999) {
            throw new IllegalStateException("当日迁移序号已用完");
        }
        var className = new StringBuilder(String.format(Locale.ROOT, "V%s%04d__", day, sequence));
        for (String word : name.split("_")) {
            className.append(Character.toUpperCase(word.charAt(0))).append(word.substring(1));
        }
        return Files.writeString(directory.resolve(className + ".java"), source(className.toString(), table, create), CREATE_NEW);
    }

    /** 保留 Hyperf 三种模板的结构，未填写的操作在执行时明确报错。 */
    private static String source(String className, String table, boolean create) {
        String up = """
                        throw new UnsupportedOperationException("请填写迁移操作");
                """;
        String down = up;
        if (create) {
            up = """
                            schema.create("%s", table -> {
                                table.bigIncrements("id");
                                table.datetimes();
                            });
                    """.formatted(table);
            down = """
                            schema.dropIfExists("%s");
                    """.formatted(table);
        } else if (table != null) {
            up = """
                            schema.table("%s", table -> {
                                throw new UnsupportedOperationException("请填写改表操作");
                            });
                    """.formatted(table);
            down = up;
        }
        return """
                package db.migration;

                import dev.sqltool.Migration;

                public class %s extends Migration {

                    /** 应用本次迁移。 */
                    @Override
                    public void up() {
                %s    }

                    /** 声明反向操作，供 preview-down 查看。 */
                    @Override
                    public void down() {
                %s    }
                }
                """.formatted(className, up, down);
    }
}
