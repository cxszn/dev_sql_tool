package db.migration;

import dev.sqltool.Migration;

/** 芋道 IoT 模块的设备标签，编码在同一租户内唯一。 */
public class V202612150001__CreateIotDeviceTagTable extends Migration {

    /** 建立设备标签表及租户内唯一索引。 */
    @Override
    public void up() {
        schema.create("iot_device_tag", table -> {
            table.comment("设备标签");
            table.id();
            table.tenant();
            table.string("code", 64).comment("租户内唯一的标签编码");
            table.string("name", 100).comment("标签名称");
            table.tinyInteger("status").defaultValue(0).comment("0 启用，1 停用");
            table.operatorBy();
            table.deleted();

            table.unique(columns("tenant_id", "code"), "uk_tenant_code");
        });
    }

    /** 供 preview-down 查看。执行该 SQL 将删除整张示例表。 */
    @Override
    public void down() {
        schema.dropIfExists("iot_device_tag");
    }
}
