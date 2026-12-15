package cn.iocoder.yudao.module.iot.dal.mysql.device;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import cn.iocoder.yudao.module.iot.dal.dataobject.device.IotDeviceTagDO;
import org.apache.ibatis.annotations.Mapper;

/** 设备标签的数据访问接口。 */
@Mapper
public interface IotDeviceTagMapper extends BaseMapperX<IotDeviceTagDO> {
}
