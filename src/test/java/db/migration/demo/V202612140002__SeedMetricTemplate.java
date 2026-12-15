package db.migration.demo;

import dev.sqltool.Migration;

public class V202612140002__SeedMetricTemplate extends Migration {

    /** 初始化两个租户，第二个租户使用同名编码验证范围。 */
    @Override
    public void up() {
        data.table("demo_metric_template").insert(
                row -> row.set("tenant_id", 1001L).set("code", "temperature").set("name", "温度"),
                row -> row.set("tenant_id", 1001L).set("code", "demo_metric").set("name", "示例指标"),
                row -> row.set("tenant_id", 1002L).set("code", "demo_metric").set("name", "其他租户的指标"));
    }
}
