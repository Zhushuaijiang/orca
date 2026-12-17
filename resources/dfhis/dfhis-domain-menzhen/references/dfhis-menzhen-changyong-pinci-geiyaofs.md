# 门诊常用给药方式与常用频次个人范围过滤口径（DFHIS-33383）

## 1. 适用场景与触发词

- 门诊医生站（`df-web-menzhenysz`）西成药处方或门诊组套管理西成药表头齿轮「常用给药方式设置」「常用频次设置」右侧串显其他医生的常用项，或保存常用设置时误修改/误作废其他医生记录。
- 西成药行内「给药方式」「频次」下拉框把其他医生的常用项排在最前面，或切换登录账号后仍沿用上一个医生的常用缓存。
- 基础服务（`df-mic-jichufw`）`/gy-jichufw/changYongYz/getList`、`/changYongYz/getByUser` 在个人范围查询时未按 `fanWeiId` 隔离。

## 2. 核心数据表与字段口径

- **物理表**：`df_zhushuju.gy_changyongyz`（实体 `GY_ChangYongYz`，请求 `ChangYongYzReq` 位于共享 `df-his-api` `mic-gy-jichufw-api`）。
- **业务维度**：
  - `yiZhuLx = 31`：门诊常用频次（`pinCiId` / `pinCiMc`）。
  - `yiZhuLx = 32`：门诊常用给药方式（`geiYaoFsId` / `geiYaoFsMc`）。
  - `shiYongFw = 5`：个人范围（注意历史 `getByUser` 旧接口曾用 `shiYongFw = 1` 表示个人，Service 层个人守卫须同时覆盖 `1` 和 `5`）。
  - `fanWeiId`：当前登录医生 `yongHuId`（与 `sessionStorage.userInfo.yongHuId`、`RequestContextUtil.getDangQianYhId()`、`chuangjianren` 口径一致）。
  - `zuoFeiBz = 0`：有效记录；按 `shunXuhao` 升序排列。

## 3. 前后端双端防线与兄弟入口

1. **后端 `df-mic-jichufw`（防跨线漏合与空参穿透）**：
   - `ChangYongYzDslRepositoryImpl.getList` / `getByUser`：必须同时拼接 `shiYongFw`、非空 `fanWeiId.trim()`、`yiZhuLxList`、`zuoFeiBz`，并按 `shunXuhao.asc(), changYongYzId.asc()` 稳定排序（15.3 分支曾因 `DFHIS-31079` 只挑前端漏挑后端提交导致缺 `fanWeiId` 条件）。
   - `ChangYongYzServiceImpl`：当 `shiYongFw` 为个人（`1` 或 `5`）且 `fanWeiId` 为空白时，自动回填 `RequestContextUtil.getDangQianYhId()`；若回填后仍为空白，必须 **fail-closed** 直接返回空分页/空列表，禁止穿透查询全表个人数据。
2. **前端 `df-web-menzhenysz`（防未升级后端脏响应、误删他人记录与跨账号缓存串用）**：
   - 共享工具 `src/pages/menZhenBl/utils/changYongPinCiGeiYaoFs.js` 与弹窗 `src/pages/menZhenBl/dialog/changYongPinCiGeiYaoFsDialog.vue`：在 `queryChangYongPinCiGeiYaoFs`、`ChangYongPinCiGeiYaoFsDialog.initData`、`sortWithChangYongFirst`、`buildChangYongYzSaveList` 四处统一经过 `filterPersonalChangYongList` 校验 `Number(shiYongFw) === 5 && String(fanWeiId).trim() === currentYongHuId && ![1, '1'].includes(zuoFeiBz)`。特别注意 `buildChangYongYzSaveList` 的 `originalCommonList` 必须先过滤为本人记录，否则点「确定」会把他人记录标为 `dtoState = Delete`！
   - **真假组件与兄弟入口**：
     - 门诊病历西成药真身是 `src/pages/menZhenBl/components/cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue`（外层同名 `cmpXiChengCfNew.vue` 是未挂载废弃副本，勿改错）。
     - 兄弟入口 `src/pages/menZhenZuTaoGl/compoments/zuTaoDataYaoPinXcy.vue`（门诊组套管理-西成药）共用同一套工具与弹窗，修改缓存逻辑（如 `changYongPinCiGeiYaoFsUserId` 随当前 `yongHuId` 变化重拉）时必须两处同步修改。
   - **门户构建提示**：`df-web-menzhenysz` 的 `yarn build` 默认 `publicPath: './'`，而 `/apps/04/` 门户部署包需使用 `yarn build:new`（`--mode test`，加载 `.env.test` 中 `VUE_APP_ISNEW=true` 生成 `publicPath: '/apps/04/'`）。
