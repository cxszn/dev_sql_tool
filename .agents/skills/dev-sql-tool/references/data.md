# 数据变更

- 一次性初始化、回填和修正各自使用新的版本类。先查主键、实际唯一约束和已有记录。禁止通过拼接 SQL、清空整表或覆盖现有配置来避免冲突。
- 迁移绕过业务应用拦截器。涉及租户时显式限定租户和业务键。全局表则按实际唯一范围定位。只更改需求中的字段。确认是否需要处理已删除的记录。
- `insert` 接收一个或多个行回调，默认期望插入对应行数。过滤条件不能作为新增值传入。用明确的唯一键处理冲突，禁止凭空调用 `updateOrInsert()`。
- `where`、`whereIn` 和 `expectRows` 返回新的条件对象，必须保留返回值或继续链式调用。多条件取交集。`where("code", null)` 表示 IS NULL。更新和删除前先核对过滤条件与目标数量。
- `update`、`softDelete`、`restore`、`delete` 要求明确条件，默认预期影响一行。仅在目标行数有依据时设置 `expectRows(n)`，禁止为消除异常放宽条件或随意改期望值。

以下是独立片段，假定租户、编码和表结构均已核实。示例值不能替代真实范围。

```java
var metrics = data.table("demo_metrics");
metrics.insert(row -> row.set("tenant_id", 1001L).set("code", "temperature").set("name", "温度"));
```

```java
var target = data.table("demo_metrics").where("tenant_id", 1001L).where("code", "temperature");
target.where("deleted", false).update(row -> row.set("name", "环境温度"));
```

`softDelete()` 和 `restore()` 读写 `deleted` 标记，并检查原状态。`table.softDeletes()` 创建的 `deleted_at` 是独立的时间列，必须按项目约定处理。`delete()` 是物理删除，执行前核对授权、关联影响和可恢复性。

执行后核对目标行、非目标租户及相关业务行为。影响行数不符时先排查数据与条件，不能直接重试。
