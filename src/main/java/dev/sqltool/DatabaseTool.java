package dev.sqltool;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.flywaydb.core.api.MigrationVersion;

import java.io.PrintStream;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.Map;
import java.util.Set;

/** 独立命令行入口，既不加载 Spring，也不读取业务服务的数据源。 */
public final class DatabaseTool {

    private static final String USAGE = """
            dev_sql gen:migration 名称 [--create=表名|--table=表名]  在本项目生成 Java 迁移，不连接数据库
            dev_sql status           查看已执行和待执行的版本
            dev_sql preview [版本]    只渲染待执行的 Java 迁移
            dev_sql preview-down 版本 只查看单个版本的反向 SQL，不执行回退
            dev_sql migrate [版本]    写入目标库，按顺序执行至指定版本或最新版
            dev_sql validate         校验 Flyway 历史
            dev_sql baseline 版本     写入已有库起始版本（含该版本）
            dev_sql schema           导出当前库表结构至 schema/，不导出业务数据
            连接使用 DEV_SQL_URL、DEV_SQL_USER、DEV_SQL_PASSWORD。不会读取 application.yaml。
            """;

    /** 失败时返回非零退出码，避免将连接凭证写入控制台。 */
    public static void main(String[] args) {
        try {
            run(args, System.getenv(), Path.of(""), System.out);
        } catch (Exception e) {
            String message = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            // Flyway 会包装 Java 迁移抛出的行数不匹配等业务错误。
            for (Throwable cause = e.getCause(); cause != null; cause = cause.getCause()) {
                if (cause instanceof IllegalStateException || cause instanceof IllegalArgumentException) {
                    if (cause.getMessage() != null) {
                        message = cause.getMessage();
                    }
                    break;
                }
                if (cause instanceof java.sql.SQLException sql) {
                    message += " (SQLState " + sql.getSQLState() + ", MySQL " + sql.getErrorCode() + ")";
                }
            }
            String password = System.getenv("DEV_SQL_PASSWORD");
            System.err.println("数据库工具执行失败：" + (password == null || password.isEmpty()
                    ? message : message.replace(password, "***")));
            System.exit(1);
        }
    }

    /** 校验命令和显式连接信息后，仅执行所选操作。 */
    static void run(String[] args, Map<String, String> env, Path project, PrintStream out) throws Exception {
        if (args.length == 0 || Set.of("help", "--help", "-h").contains(args[0])) {
            out.print(USAGE);
            return;
        }
        String command = args[0];
        if ("gen:migration".equals(command)) {
            Path directory = project.resolve("src/main/java/db/migration");
            out.println("已生成迁移文件 " + MigrationGenerator.generate(directory, args).toAbsolutePath());
            return;
        }
        boolean requiresVersion = Set.of("baseline", "preview-down").contains(command);
        boolean acceptsVersion = requiresVersion || Set.of("migrate", "preview").contains(command);
        if ((!acceptsVersion && !Set.of("status", "schema", "validate").contains(command))
                || args.length > (acceptsVersion ? 2 : 1) || (requiresVersion && args.length != 2)) {
            throw new IllegalArgumentException(USAGE);
        }
        String version = args.length == 2 ? args[1] : null;
        if (version != null && !version.matches("[0-9]+([._][0-9]+)*")) {
            throw new IllegalArgumentException("请指定数字版本号");
        }
        String url = env.getOrDefault("DEV_SQL_URL", "");
        String user = env.get("DEV_SQL_USER");
        String password = env.get("DEV_SQL_PASSWORD");
        if (!url.matches("jdbc:mysql://[a-zA-Z0-9._-]+(:[0-9]+)?/[a-zA-Z0-9_-]+")
                || user == null || user.isBlank() || password == null || password.isEmpty()) {
            throw new IllegalArgumentException("请设置 DEV_SQL_URL（jdbc:mysql://主机:端口/库名）、DEV_SQL_USER 和 DEV_SQL_PASSWORD");
        }
        out.println("目标 MySQL：" + url.substring("jdbc:mysql://".length()));
        if ("schema".equals(command)) {
            Path output = project.resolve("schema");
            try (var connection = DriverManager.getConnection(url, user, password)) {
                connection.setReadOnly(true);
                int count = SchemaExporter.export(connection, output);
                out.println("已导出 " + count + " 张表至 " + output.toAbsolutePath());
            }
            return;
        }

        var config = Flyway.configure().dataSource(url, user, password).locations("classpath:db/migration")
                .createSchemas(false).baselineOnMigrate(false).cleanDisabled(true).skipDefaultCallbacks(true);
        if ("baseline".equals(command)) {
            config.baselineVersion(version).load().baseline();
            out.println("已登记起始版本 " + version);
            return;
        }
        if (version != null && !"preview-down".equals(command)) {
            config.target(MigrationVersion.fromVersion(version));
        }
        Flyway flyway = config.load();
        switch (command) {
            case "status" -> {
                MigrationInfo[] all = flyway.info().all();
                out.println("版本\t状态\t说明");
                for (var item : all) {
                    out.printf("%s\t%s\t%s%n", item.getVersion(), item.getState().getDisplayName(), item.getDescription());
                }
                if (all.length == 0) {
                    out.println("没有迁移记录或可用版本");
                }
            }
            case "validate" -> {
                flyway.validate();
                out.println("Flyway 历史校验通过");
            }
            case "migrate" -> out.println("本次成功执行 " + flyway.migrate().migrationsExecuted + " 个迁移");
            case "preview" -> {
                var info = flyway.info();
                for (var item : info.all()) {
                    if (item.getState().isFailed()) {
                        throw new IllegalStateException("存在失败的迁移 " + item.getVersion() + "，请先核对 status 和实际数据库");
                    }
                }
                out.print(preview(info.pending(), false));
            }
            case "preview-down" -> {
                var target = MigrationVersion.fromVersion(version);
                for (var item : flyway.info().all()) {
                    if (target.equals(item.getVersion()) && item.getState().isResolved()) {
                        out.print(preview(new MigrationInfo[]{item}, true));
                        return;
                    }
                }
                throw new IllegalArgumentException("没有找到本地迁移版本 " + version);
            }
        }
    }

    /** 只对受支持的迁移构建完整预览，不把部分 SQL 当作全部结果。 */
    private static String preview(MigrationInfo[] pending, boolean reverse) throws ReflectiveOperationException {
        StringBuilder sql = new StringBuilder();
        for (var item : pending) {
            Class<?> type = Class.forName(item.getScript());
            if (!Migration.class.isAssignableFrom(type)) {
                throw new IllegalArgumentException("无法预览非本工具的迁移：" + item.getScript());
            }
            Migration migration = type.asSubclass(Migration.class).getConstructor().newInstance();
            sql.append("-- ").append(item.getScript()).append(reverse ? " down\n" : "\n").append(migration.preview(reverse));
        }
        return pending.length == 0 ? "没有待执行的迁移\n" : sql.toString();
    }
}
