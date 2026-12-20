# dfhis-frontend-unit-test-guide 历史完整触发场景说明

```yaml
name: dfhis-frontend-unit-test-guide
description: >-
  DFHIS 前端项目（df-web-*、Vue 2 + Vue CLI 4 + Jest）单元测试编写与交付门禁。默认基线 Vue 2 + Vue CLI 4 + @vue/cli-plugin-unit-jest + jest；例外：df-web-main 无测试运行器，用 tests/*.test.mjs + node 直跑；df-web-vte 用 node --test tests/unit/*.test.mjs。触发词：前端单测、jest、spec.js、vue unit test、component test、覆盖率、test scaffolding、纯函数抽取、可编辑复制、新建 utils 写测试、feign 字段归一、runInBand 全量存量失败、基线同样失败、存量红项用户点名要求修复、验收漏项、@babel/parser Unexpected token、zhuyuanysz 单测失败判读、menzhenysz 单测失败判读、无 Git 历史回归、固定 SHA 测试前置、TZ=UTC 日期断言、node assert 测试链注册与跨测试 require 耦合、真实源码方法抽取、sourceMethodTestUtil、with(this) 假 ctx、新测试证明旧代码失败、vue-jest buble 模板编译失败、parseComponent 整脚本提取、SFC 整脚本测试、dfhis33048_extract、worktree yarn --offline 离线装依赖、no-new-func 复核打回、vm.runInThisContext 跨 realm deepStrictEqual、改动文件定向 lint 零错误门禁、df-web-vte prettier 门禁、docs 格式化失败、format:check、接口来源切换后既有 mock 失效、Number of calls: 0、import provenance 回归、Vue 2.7 mapActions 与 mixin computed 同名、夹具用了不存在的枚举、单测绿但线上不触发、映射管线回归、handler 全接线回归。当在 df-web-* 前端仓新增 utils 纯函数、为 DFHIS 需求写前端测试、CI 报"零测试交付"、Reopen 修复需补回归测试时使用。
```
