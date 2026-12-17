# 旧医保99 与 Dataforge 归属拓扑

场景：性能专项（C01–C03）、医保域、Dataforge/动态查询任务需要定位前端归属、后端服务源码缺口、配置库位置或外部系统登记时，先按本条定位，不再全盘 find。来源：DFHIS-32384（2026-10-21）资料验证实测，证据登记册随该需求附件。

- 旧医保99 = `df-web-yibaogl`，gitlab `df-his-yb` 组独立应用（yingYongId 990101，xitongid 99）。fr-ui 是 `@df_scope/fr-ui-vue` 东昉自研框架，**不是帆软**；菜单走 `gy_caidan → rukoudz`。
- 本机工作区缺 5 个后端服务（df-his-api 下只有 api jar，以 Feign 服务名为准）：`winbff-yibaogl`、`yb-service`（省适配在其内部）、`yb-yibaogl`（云效变更字段里仓库名叫 df-mic-yibaogl，见 DFHIS-32675）、`agg-zhuyuanfyjf`、`df-dataforge`。缺源码直接按 Feign 服务名向对应组索取（2026-10-21 曾记医保域源码联系王哲宏；注意云效需求与开发测试分配按 `yunxiao-contacts` 2026-12-01 规则严禁分给王哲宏，一律改分给刘淼和黄磊）。
- `df-dataforge` 配置存自有库 `GY_xuNiHuaSjpz/Mx`，HIS 主库无此表；配置导出（SQL+视图 DDL）归平台组。
- DongTaiCx（动态查询）实际配置在 `df_zhushuju.gy_dongtaifwpz`(sql 列) / `gy_dongtaitjpz`(条件 + shifoufy/meiyets 分页)；病案出院病人查询 = df-bff-bingan `/bingAnPdf/getChuYuanBrList` 串行两次 `shuJuCx("病案出院病人查询分页"/"…分页总数")`。
- 外部系统登记表 = `gy_dizhipz`（web 地址 152:8015 OAuth appid=81 报表中心、帆软 192.168.1.134:8075、PACS 等）；帆软 .cpt 约 3360 张，可用 his MCP `report_by_sql`/`report_by_table`/`report_full_sql` 检索。

判断口径：源码不在工作区/配置不在主库时，登记为具名外部依赖（写清责任组与所需产物），不要用代码阅读冒充运行期证据。
