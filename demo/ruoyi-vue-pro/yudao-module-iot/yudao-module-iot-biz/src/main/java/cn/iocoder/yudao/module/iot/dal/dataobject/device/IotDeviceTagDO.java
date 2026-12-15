package cn.iocoder.yudao.module.iot.dal.dataobject.device;

import cn.iocoder.yudao.framework.tenant.core.db.TenantBaseDO;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.EqualsAndHashCode;

/** 设备标签，租户、审计和逻辑删除字段由芋道基类提供。 */
@Data
@EqualsAndHashCode(callSuper = true)
@TableName("iot_device_tag")
public class IotDeviceTagDO extends TenantBaseDO {
    @TableId
    private Long id;
    private String code;
    private String name;
    private Integer status;
}
