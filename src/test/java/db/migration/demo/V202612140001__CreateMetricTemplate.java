package db.migration.demo;

import dev.sqltool.Migration;

public class V202612140001__CreateMetricTemplate extends Migration {

    /** 创建隔离演示表。 */
    @Override
    public void up() {
        schema.create("demo_metric_template", table -> {
            table.comment("示例指标模板");
            table.bigIncrements("id");
            table.unsignedBigInteger("tenant_id").comment("租户编号");
            table.string("code", 64).comment("指标编码");
            table.string("name", 100).comment("指标名称");
            table.tinyInteger("status").defaultValue(0).comment("0 启用，1 停用");
            table.string("remark", 255).nullable().comment("备注");
            table.booleanColumn("deleted").defaultValue(false).comment("是否删除");
            table.datetimes();
            table.unique(columns("tenant_id", "code"), "uk_tenant_code");
            table.index(columns("tenant_id", "status"), "idx_status");
        });
    }

    /** 预览删除示例表的反向语句。 */
    @Override
    public void down() {
        schema.dropIfExists("demo_metric_template");
    }
}
