# 只读回调候选扫描

这组工具用于缩小人工审计范围，不自动修复，不把命中数当缺陷数。必须继续核真实绑定、实参契约、业务可达输入和异常传播路径。

## 环境与范围

使用已有 Node 环境，从已经安装 `@babel/parser`、`vue-template-compiler` 的 Vue 2 项目目录执行；解析依赖从当前目录解析。不要为了扫描自动更新业务依赖或锁文件。

准备显式仓库清单，例如：

```json
{
  "root": "/absolute/path/his/web",
  "repositories": [
    { "name": "df-web-example", "path": "/absolute/path/his/web/category/df-web-example" }
  ]
}
```

输出路径放会话证据目录。库存工具读取每仓当前检出版本和未忽略的未跟踪文件，记录 branch、HEAD、Git 状态，覆盖 Vue/JS/CJS/MJS/TS/TSX/JSX。排除 `node_modules/dist/build/coverage/vendor/vendors/static/.git` 目录与 `.min.js`；排除项不属于已扫描结论，`lib/libs` 没有一概排除。它不会 fetch、切分支、安装依赖或调用业务接口。

## 执行

将下例路径替换为当前机器的真实绝对路径；在已有依赖的 Vue 2 项目工作目录执行。

```bash
node /absolute/skills/dfhis-devextreme-render-callback-safety/scripts/self-test.cjs
node /absolute/skills/dfhis-devextreme-render-callback-safety/scripts/grid-callback-inventory.cjs --manifest /absolute/session/repositories.json --output /absolute/session/inventory.json
node /absolute/skills/dfhis-devextreme-render-callback-safety/scripts/grid-callback-extract.cjs /absolute/session/inventory.json /absolute/session/callbacks.json
```

`self-test.cjs` 使用临时 Git 仓，覆盖原始错误/正确 `.value` 接收者、raw formatter 排除、模板别名、属性赋值回调、带默认值和改名的解构参数、带守卫的事件仍只算候选、tracked/untracked 文件、生成目录排除及可恢复/不可恢复语法错误，结束后删除临时文件。

## 阅读结果

- `directPrimitiveCalls`：回调首参直接调用数值/字符串/数组方法；核实首参是否包装对象。`formatter` 收原值时不能机械增加 `.value`。
- `valuePrimitiveCalls`：首参 `.value` 调方法；先核实际类型、空值和 SDK 汇总行为，不能仅因没有可选链就定缺陷。
- `eventDataReads`：事件 `.data.*` 读取；必须区分数据行、表头、分组和详情事件，检查前置守卫。
- `unprotectedParsers`：历史字段名，仅表示 JSON/decode 调用命中；工具没有判定 try/catch 或是否真的“未保护”。
- `parseErrors`：`recovered: true` 表示错误恢复后继续提取，不能声称源码语法通过；`false` 表示该文件未能提取。`unparsedFiles` 必须随结论披露。
- `bodyTruncated`：超过 5,000 字符的回调只保留开头，需回原文件补读。

当前工具不完成模板内联表达式、跨文件 mixin/import 别名、解构参数、局部别名、嵌套遮蔽和完整数据流分析。需补查模板命中行、共享封装及引用入口。方法名也可能对应其他组件契约，不能以命名证明它一定是 DevExtreme 回调。

## 结论门槛

1. 扫描零命中只证明这次模式在这次源码范围未命中。
2. 函数能在伪造的空对象下抛错，不代表 SDK 会传这个空对象；先证明契约和可达性。
3. Vue 事件监听器可能捕获业务异常；`calculateCellValue` 等 SDK 选项又可能直接传播。分别验证，不把任何 `TypeError` 都升级为共享调度挂起。
4. 同一个 SDK 模块中验证到的挂起，不能扩大成所有微前端、iframe 或独立打包副本都共享。
5. 保存分支/HEAD、扫描排除项、解析缺口、排除的误报及已复现问题。收尾核对 Git 状态，保留原有改动，不恢复或覆盖并发工作。
