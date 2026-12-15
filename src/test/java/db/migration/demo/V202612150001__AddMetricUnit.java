package db.migration.demo;

import dev.sqltool.Migration;

public class V202612150001__AddMetricUnit extends Migration {

    /** 扩展表结构并保留原有数据。 */
    @Override
    public void up() {
        schema.table("demo_metric_template", table -> {
            table.string("unit", 32).nullable().comment("指标单位").after("name");
            table.unsignedTinyInteger("precision_scale").defaultValue(0).comment("小数位数").after("unit");
        });
    }

    /** 预览移除本次新增的列。 */
    @Override
    public void down() {
        schema.table("demo_metric_template", table -> {
            table.dropColumn(columns("precision_scale", "unit"));
        });
    }
}
