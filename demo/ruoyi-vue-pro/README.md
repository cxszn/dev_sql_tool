# 芋道单体版 · IoT 设备标签示例

这个示例为 `ruoyi-vue-pro` 的 IoT 模块增加一张设备标签表 `iot_device_tag`。同一租户内编码唯一，不同租户可以使用相同编码。

| 文件 | 用途 |
| --- | --- |
| [yudao-database/pom.xml](yudao-database/pom.xml) | 独立 Maven 迁移工程，依赖 `cn.cxszn:dev-sql-tool:0.0.1` |
| [dev_sql.cmd](yudao-database/dev_sql.cmd) | Windows 迁移入口 |
| [CreateIotDeviceTagTable.java](yudao-database/src/main/java/db/migration/V202612150001__CreateIotDeviceTagTable.java) | 已写好的建表迁移，包含反向 SQL 声明 |
| [IotDeviceTagDO.java](yudao-module-iot/yudao-module-iot-biz/src/main/java/cn/iocoder/yudao/module/iot/dal/dataobject/device/IotDeviceTagDO.java) | 继承芋道的 `TenantBaseDO`，映射标签表 |
| [IotDeviceTagMapper.java](yudao-module-iot/yudao-module-iot-biz/src/main/java/cn/iocoder/yudao/module/iot/dal/mysql/device/IotDeviceTagMapper.java) | 继承芋道的 `BaseMapperX`，提供数据访问接口 |

## 运行独立迁移

只需 JDK 25、Maven 3.9 和一个空白 MySQL 8.4 测试库。示例已包含迁移文件，可以直接运行，无需重新生成或启动 `yudao-server`。

### 1. 准备工具依赖

首次使用时，在 **dev-sql-tool 仓库根目录** 运行以下 PowerShell 命令。若本机已安装对应版本的 Maven 包，可跳过安装命令。

```powershell
.\dev_sql install
cd .\demo\ruoyi-vue-pro\yudao-database
.\dev_sql help
```

如果已在 `demo/ruoyi-vue-pro/`，只需进入 `yudao-database/`。单独复制示例时，也可按[发行附件安装说明](../../README.md#接入项目)准备依赖。以下命令都在迁移工程内执行，使用 `.\dev_sql` 确保调用本目录脚本。

### 2. 检查目标并预览

先在本地准备空库 `yudao_demo`，按实际情况替换地址和端口。连接信息由当前终端提供，工具不会读取芋道的 Spring 数据源配置。

```powershell
$env:DEV_SQL_URL = 'jdbc:mysql://127.0.0.1:3306/yudao_demo'
$env:DEV_SQL_USER = Read-Host '数据库用户名'
$env:DEV_SQL_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host '数据库密码' -AsSecureString)).Password

.\dev_sql status
.\dev_sql preview
```

空库首次运行应只看到 `202612150001` 处于 `Pending` 状态。预览中应包含 `iot_device_tag` 和联合唯一索引 `uk_tenant_code (tenant_id, code)`。

### 3. 建表并导出结构

**`migrate` 会写库。** 核对库名、待执行版本和 SQL 后再继续。

```powershell
.\dev_sql migrate
.\dev_sql validate
.\dev_sql schema
Get-Content .\schema\iot\iot_device_tag.md -Encoding utf8
Remove-Item Env:DEV_SQL_PASSWORD
```

首次成功执行 1 个迁移。未增加新版本时，再次运行 `migrate` 应执行 0 个迁移。导出文档包含 10 个字段、主键和联合唯一索引。`schema/` 和 `target/` 为本地生成目录，已忽略。

## 接入现有芋道项目

1. 将 `yudao-database/` 的 POM、启动脚本和迁移源码放在与 `yudao-server/` 同级的目录，在 IDEA 中单独加载该 POM。无需将其加入根 POM 的 `<modules>`，也无需在业务模块中引入迁移工具。
2. 本示例只提供 `yudao-module-iot-biz` 所需的两个 Java 文件。按相同包路径将实体和 Mapper 合入已有 IoT 模块，由该模块提供芋道框架、MyBatis-Plus 和 Lombok 依赖。
3. 已有迁移工程请先检查版本、表名及索引是否冲突，只合入所需变更。首次接入非空库前，先核对[起始版本和迁移范围](../../README.md#命令参考)。不要将示例迁移直接应用到业务库。

### 公共字段与实体映射

`IotDeviceTagDO` 只声明 `id`、`code`、`name` 和 `status`。其余字段由父类提供。

| 迁移写法 | MySQL 列 | 芋道实体 |
| --- | --- | --- |
| `table.tenant()` | `tenant_id` | `TenantBaseDO.tenantId` |
| `table.operatorBy()` | `creator`、`create_time`、`updater`、`update_time` | `BaseDO` 的创建人、创建时间、更新人和更新时间 |
| `table.deleted()` | `deleted`，类型为 `BIT(1)` | `BaseDO.deleted`，由 `@TableLogic` 标记 |

这里使用 `operatorBy()` 和 `deleted()` 对齐芋道字段，无需再调用 `datetimes()` 或 `softDeletes()`。逻辑删除只改变 `deleted`，原记录仍占用租户内的标签编码。

### 验证范围

在 JDK 25、MySQL 8.4.11 和 MyBatis-Plus 3.5.18.1 环境中，使用芋道的 `BaseMapperX`、`TenantDatabaseInterceptor` 和 `DefaultDBFieldHandler` 验证了以下行为。

- 两个租户都能创建编码为 `vip` 的标签，创建和更新时间均已填入。
- 租户 A 按主键查询租户 B 的标签返回空，尝试删除影响 0 行。
- 租户 A 删除自己的标签后，库中该行的 `deleted` 变为 1，租户 B 的同名标签仍可查询。

迁移命令只负责表结构，不会写入上述验证数据。租户过滤和审计填充由芋道运行时提供。单独测试 Mapper 时，如果插入报错 `Column 'create_time' cannot be null`，请检查是否已注册 `DefaultDBFieldHandler`。实测范围为隔离库中的独立迁移和 Mapper 读写，未启动完整服务或调用管理端接口。
