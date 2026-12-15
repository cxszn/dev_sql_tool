package db.migration.demo;

import dev.sqltool.Migration;

public class V202612150002__UpdateMetricTemplate extends Migration {

    /** 仅补充指定租户的指标，保留其他租户同名记录。 */
    @Override
    public void up() {
        var metrics = data.table("demo_metric_template");
        var tenant = metrics.where("tenant_id", 1001L);
        tenant.where("code", "temperature").where("deleted", false)
                .update(row -> row.set("unit", "°C").set("precision_scale", 0));
        metrics.insert(row -> row.set("tenant_id", 1001L).set("code", "humidity")
                .set("name", "湿度").set("unit", "%"));
        tenant.where("code", "demo_metric").softDelete();
    }
}
