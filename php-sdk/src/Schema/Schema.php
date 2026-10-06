<?php

declare(strict_types=1);

namespace SqlStudio\Schema;

/**
 * 静态 SQL 结构入口；仅位置参数，不连接数据库、不执行回调。
 * table 支持表名或限定名称；PostgreSQL 省略 schema 时编译为 public。
 * MySQL 未限定表名使用执行 SQL 时的当前数据库，限定名称表示 database.table。
 * create/seed/table 只接受一个 Blueprint 参数的普通闭包；不支持箭头函数或 use 捕获。
 */
final class Schema
{
    /**
     * 创建表；表已存在时执行 SQL 会报错，请按需要显式声明删除。
     * @param \Closure(Blueprint): void $callback 单个 Blueprint 参数的普通闭包。
     */
    public static function create(string $table, \Closure $callback): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 声明既有表的完整参考结构，供 keyed data() 检查字段和输出 INSERT。
     * 不创建/修改表、索引或注释，不调整序列与 AUTO_INCREMENT。
     * 自增字段必须显式提供种子值；既有记录、外键及自增状态须在数据库核实。
     * 同一表不能与 create/table/drop 等操作混用；回调不能包含删除或重命名操作。
     * @param \Closure(Blueprint): void $callback 来自真实结构的列、默认值、索引和约束声明，不能按数据猜测类型。
     */
    public static function seed(string $table, \Closure $callback): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 修改既有表；支持增删/重命名列及索引约束，不支持 change()。
     * @param \Closure(Blueprint): void $callback 单个 Blueprint 参数的普通闭包。
     */
    public static function table(string $table, \Closure $callback): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 生成 DROP TABLE IF EXISTS；执行 SQL 会删除表和数据，不加 CASCADE。
     */
    public static function dropIfExists(string $table): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 生成 DROP TABLE；执行 SQL 会删除表和数据，不加 CASCADE。
     */
    public static function drop(string $table): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 重命名同一 schema 内的表；不支持跨 schema 移动。
     */
    public static function rename(string $from, string $to): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 仅 PostgreSQL：生成 DROP SEQUENCE IF EXISTS；应先删除使用此序列的表或列。
     * MySQL 不使用独立序列，目标为 MySQL 时拒绝转换。
     */
    public static function dropSequenceIfExists(string $sequence): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }

    /**
     * 仅 PostgreSQL：生成 DROP SEQUENCE；应先删除使用此序列的表或列。
     * MySQL 不使用独立序列，目标为 MySQL 时拒绝转换。
     */
    public static function dropSequence(string $sequence): void
    {
        throw new \LogicException('此文件仅提供 SqlStudio IDE 提示；请通过客户端、CLI 或 MCP 静态转换 PHP，不要执行迁移或 SDK。');
    }
}
