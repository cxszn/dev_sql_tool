# SqlStudio PHP 编写提示 SDK

版本 **0.8.2**，PHP 语法要求 **8.0+**。本目录为 Migration SQL Studio 的静态 PHP 编写语言提供类、方法签名、链式补全与中文悬浮说明，不是数据库迁移执行器。目标数据库支持 PostgreSQL 16 / 18 和 MySQL 5.7 / 8.0 / 8.4；具体方言与版本在客户端、CLI 或 MCP 的转换选项中选择。

客户端、CLI 和 MCP 直接解析 PHP 源码，不加载本 SDK，不需要安装 PHP 或 Composer，也不会运行 `up()` / `data()`。SDK 的具体方法会抛出 `LogicException`，避免把声明误当成可运行程序。**请勿用 `php migration.php` 执行，也不需要向迁移中添加 require/autoload 语句。**

## 使用方式

迁移文件使用三个入口：

```php
use SqlStudio\Migrations\Migration;
use SqlStudio\Schema\Blueprint;
use SqlStudio\Schema\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('product_brand', static function (Blueprint $table) {
            $table->id()->comment('品牌编号');
            $table->string('name', 255)->comment('品牌名称');
            $table->timestamp('create_time', null)->useCurrent();
        });
    }
};
```

让 IDE 同时索引迁移目录与本 SDK 的 `src`。客户端固定导出 `sql-studio-sdk` 子目录；当前工程放在 `sql` 下，与 `postgresql` 并列，打开两者共同的 `sql` 父目录：

```text
sql/
├─ postgresql/
│  └─ migration/
│     └─ mall-2026-04-18-传播违法.php
└─ sql-studio-sdk/
    ├─ composer.json
    ├─ README.md
    ├─ sql-studio.code-workspace
   └─ src/
      ├─ Migrations/Migration.php
      └─ Schema/...
```

迁移转换输入仍选择 `migration`。SDK 含 `.php` 声明文件，**不要将 SDK 放进转换输入目录**，否则递归扫描可能把声明误当迁移。也不要同时索引多个 SDK 副本，以免重复类。

## VS Code + Intelephense

推荐用 VS Code 或 Cursor 打开 SDK 内的 **`sql-studio.code-workspace`**（也可双击后选择对应编辑器）。这是一个单根工作区，打开 SDK 的父目录，因此会同时包含迁移与 SDK。已内置 PHP 8.0、32 MiB 文件索引上限和备份/事务目录排除，无需修改全局设置。需要编辑器中已有可用的 PHP 语言服务；交付工作区文件不等于已经安装或验收 IDE 插件。

[Intelephense 官方说明](https://intelephense.com/docs)要求打开包含 PHP 文件的目录才能进行项目符号索引。打开共同父目录后可索引 SDK；若只打开 migration 或采用多个工作区根目录，需要显式配置 includePaths，多个根目录不会自动互相索引。

以下为可合并到当前工作区设置的例子，SDK 路径应改成实际位置。这里没有自动修改任何用户或 IDE 设置：

```json
{
  "intelephense.environment.phpVersion": "8.0.0",
  "intelephense.environment.includePaths": [
    "D:/Project/example/sql/sql-studio-sdk/src"
  ],
  "intelephense.files.maxSize": 33554432,
  "intelephense.files.exclude": [
    "**/.git/**",
    "**/.svn/**",
    "**/.hg/**",
    "**/CVS/**",
    "**/.DS_Store/**",
    "**/node_modules/**",
    "**/bower_components/**",
    "**/vendor/**/{Tests,tests}/**",
    "**/.history/**",
    "**/vendor/**/vendor/**",
    "**/.migration-sql-backups/**",
    "**/.migration-sql-transactions/**",
    "**/.bak*/**"
  ]
}
```

默认 `intelephense.files.maxSize` 是 1,000,000 字节；包含大量初始化数据的单份 PHP 可能超过该值。示例设为 32 MiB，仍需确认实际文件没有超出。合并 `files.exclude` 时保留你已有的排除项；不要将正在使用的 SDK 目录排除。无需为此安装 Hyperf。

## JetBrains IDE

在具备 PHP 支持的 IDE 中打开共同父目录，或将 SDK `src` 加为 PHP Include Path，然后把 PHP 语言级别设为 8.0 或更高。`composer.json` 提供标准 PSR-4 映射 `SqlStudio\` → `src/`，用于工具识别，不要求运行 Composer。

[IntelliJ IDEA 官方 PHP 说明](https://www.jetbrains.com/help/idea/php.html)将 PHP 功能标为 Ultimate，并说明 PHP 插件非内置；不能假设仅安装 IntelliJ IDEA 或只打开 Java 工程就已有 PHP 提示。检查 IDE 产品/版本与已启用 PHP 支持后再配置。SDK 文件生成成功不代表 IDE 已安装插件或实际提示已验收。

## 方法范围与重要区别

| 类型 | 编写能力 |
| --- | --- |
| `SqlStudio\Migrations\Migration` | `up()`、可选 `data()`、`public bool $exists_drop` |
| `SqlStudio\Schema\Schema` | 建表、既有表种子结构参考 `seed`、改表、删表、重命名、删序列 |
| `SqlStudio\Schema\Blueprint` | 字段、宏、索引、约束与表注释 |
| `SqlStudio\Schema\ColumnDefinition` | 默认值、可空、注释、自增序列、单列索引等修饰 |
| `SqlStudio\Schema\ForeignIdColumnDefinition` | 列修饰后调用 `constrained(明确表名)` |
| `SqlStudio\Schema\ForeignKeyDefinition` | 引用列、引用表、删除/更新动作 |

- 只有字段创建方法支持命名参数，参数名与声明一致。Schema、宏、索引、外键与列修饰器使用位置参数。IDE 接受某段 PHP 语法不代表转换器接受动态表达式。
- Schema 回调使用一个 Blueprint 参数的普通闭包，不支持箭头函数、`use` 捕获、动态变量、分支、循环或原始 SQL。不要把 Blueprint 或列定义保存到变量后再调用。
- 时间字段的精度省略时为 `0`，显式 `null` 时不写精度，可写整数 `0–6`。`string/char` 长度省略或 null 均为 255。
- 新 PHP 使用 `$table->id()->comment('品牌编号');` 等自增声明，模板及 SQL → PHP 均省略 `startingValue()`。起点依据本文件 `data()` 的最大显式 ID 加 1 规划，最低为 1；没有显式 ID 时从 1 开始。原计数因此变化会单独报告，不宣称原始语义完全等价。`startingValue()` 仅保留为旧 PHP 的兼容声明，接受正十进制整数字面量或数字字符串，按显式起点校验冲突；不能传 `config()` 或计算表达式。
- `uniqueIndex()` 的第二个名称参数必须给出，可以为 null。第三个条件参数可省略；显式提供时必须是非空字段 => 标量/null 映射，只支持 AND 等值与 IS NULL。排序列支持 `['create_time' => 'desc', 'id' => 'asc']`。
- `addColumn()` 的 options、`dropPrimary()` 的名称、`uniqueIndex()` 的条件均有“省略与显式空值不同”的静态规则，详见方法 PHPDoc。SDK 中的可选参数默认值仅用于表达可省略，不会在转换时执行默认参数求值。
- `data()` 仅允许 `return` 字面量数组。单表可以直接返回行列表；多表使用 `'table' => 行列表`，保持原始表键与行顺序。不能用 `array_merge`、变量或函数生成数据。
- 需要把初始化数据的唯一键或其他约束冲突当作可忽略结果时，在对应的 `Schema::create` 或 `Schema::seed` 闭包中调用 `$table->ignoreSeed()`（无参数）。MySQL 逐行输出 `INSERT IGNORE`，PostgreSQL 输出 `ON CONFLICT DO NOTHING`；省略时仍生成普通 `INSERT`。它不会吞掉字段、类型或数据字面量错误，也不能用于 `Schema::table`。
- `Schema::seed('table', Blueprint 闭包)` 提供既有表完整结构参考，必须配合同名 keyed `data()`；只输出 INSERT，不创建表、索引或序列，也不删除或重置它们。参考表自增列必须逐行明确提供 ID；工具不连接数据库核实已有记录、约束或取号位置。
- `exists_drop=true` 仅用于单个 create，执行输出 SQL 会删除原表数据；多表应显式声明所需 DROP。
- 普通整数自增保留 PostgreSQL 原生有符号范围；显式 unsigned 仍有范围限制。自增列可使用自定义列名；反向 SQL→PHP 对序列名称及主键形式有自己的更严格校验。
- 旧文件中的 `config('key')` 是转换器支持的特殊静态写法，由客户端的显式 flat JSON 解析，仅一个参数。无框架项目的 IDE 可能提示该函数 undefined；SDK 不注册全局 config 函数，也不引入新的 Config API，以免与已有框架或 PHP 工具重名。目前已转换的七份 PHP 使用字面量表名，不受此问题影响。纯静态新文件建议直接写表名。
- 此 SDK 只声明客户端实际支持的方法，不采用 `__call` / `__callStatic` 吞掉未知方法，也不引入框架依赖。转换前仍应使用客户端预览或 validate 检查实际静态语义。

## MySQL 编写说明

同一套 `SqlStudio` 类提供两种数据库的编写提示。IDE 索引不会读取转换工作台当前选择的数据库，因此补全列表包含两个方言的方法；PHPDoc 会标明专属能力，转换器根据目标数据库拒绝不兼容的方法。

```php
Schema::create('product_brand', static function (Blueprint $table) {
    $table->engine('InnoDB');
    $table->charset('utf8mb4');
    $table->collation('utf8mb4_unicode_ci');
    $table->id();
    $table->string('name', 255)->comment('品牌名称');
    $table->dateTime('update_time', 0)->useCurrent()->useCurrentOnUpdate();
});
```

此示例应选择 MySQL 5.7、8.0 或 8.4 后预览。下列新增方法使用静态字面量参数，字符集、排序规则、长度和版本差异由转换器验证：

| 位置 | 方法 | 约束 |
| --- | --- | --- |
| `Blueprint` 表选项 | `engine(string)`、`charset(string)`、`collation(string)`、`rowFormat(string)` | 仅位置参数，返回 `void`，不能继续链式调用；当前仅支持 InnoDB |
| `Blueprint` 种子策略 | `ignoreSeed()` | 无参数；将 `data()` 的冲突转换为 MySQL `INSERT IGNORE` 或 PostgreSQL `ON CONFLICT DO NOTHING` |
| `Blueprint` 字段 | `bit(column, length = 1)`、`tinyText(column)` | 返回 `ColumnDefinition`；BIT 长度为 1–64 |
| `Blueprint` 二进制字段 | `tinyBlob(column)`、`blob(column)`、`mediumBlob(column)`、`longBlob(column)`、`varBinary(column, length)` | 返回 `ColumnDefinition`；VARBINARY 必须指定字节长度 |
| `ColumnDefinition` | `charset(string)`、`collation(string)` | 仅用于字符字段；返回 `static`，保留子类链式提示 |
| `ColumnDefinition` | `useCurrentOnUpdate(bool = true)` | 仅用于 MySQL `timestamp` / `dateTime`；默认值另用 `useCurrent()` 声明 |

上表中除 `ignoreSeed()` 外的方法是 MySQL 专属，PostgreSQL 目标会拒绝转换；`ignoreSeed()` 可用于两种方言。已有 `binary(column, length = null)` 按方言解释：MySQL 省略长度或显式 `null` 生成 `BLOB`，指定长度生成 `BINARY(length)`；PostgreSQL 仅允许一个列名参数，生成 `bytea`。二进制初始化数据使用小写 `\\x` 开头的偶数位十六进制字符串。

MySQL 使用 `AUTO_INCREMENT`，新 PHP 依据 `data()` 中的显式 ID 规划起点，最低为 1；SQL → SQL 仍保留来源计数。`sequenceType()`、`Schema::dropSequence*()` 是 PostgreSQL 专属，MySQL 目标会拒绝；部分索引和带时区字段也不能直接用于 MySQL。MySQL 5.7 的降序索引会被拒绝。当前转换器保守拒绝 TEXT/BLOB/JSON 的非 NULL 默认值，请勿把 IDE 能补全的调用当作所有数据库版本都支持。

MySQL DDL 会隐式提交，生成 SQL 不具备 PostgreSQL 同等的事务回滚语义。SDK 不连接数据库；预览、静态校验和 IDE 提示均不代表 SQL 已在真实数据库导入成功。

## 独立种子文件

SQL 结构与 INSERT 分在不同文件时，在转换工作台同时选择两者，或选择包含两者的文件夹。客户端只引用本批已选结构，优先配对同目录 `demo.sql` 与 `demo-seeders.sql`；无精确配对时要求同名表结构唯一一致，有歧义会中断，不自动读取未选邻居。

种子文件单独生成 PHP，其中 `up()` 使用 `Schema::seed` 保存完整结构参考，`data()` 保存种子行；结构文件仍单独输出，不混入种子数据。IDE 可以查看参考字段及其注释，回编时却只生成 INSERT。参考声明省略起点，不会改变数据库中已有的序列或 AUTO_INCREMENT。与 `Schema::create` 一样，参考声明的 PHP 也只供静态转换，不由 SDK 执行。

## 验收与更新

仓库测试以 PHP 8.0 语法解析六个类，将方法清单与转换器 PostgreSQL、MySQL 能力列表的并集核对，并检查链式返回、MySQL 方言说明和关键签名。人工 IDE 验收应另外确认：三个 imports 能跳转，`$table->` 可补全，`foreignId()->nullable()->constrained()` 保留类型，悬浮显示中文说明，大文件可正常索引且无重复类。

替换 SDK 时保留一个有效副本，SDK 版本与客户端版本一起更新。旧框架命名空间是否接受由客户端兼容层决定，不需要用本 SDK 覆盖框架自身的类。
