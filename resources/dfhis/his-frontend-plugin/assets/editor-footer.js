
// ===== 运行说明（不需要写任何执行代码） =====
// 平台运行时会自动执行本文件里声明的 async function performAction，
// 并把锚点上下文（已解析的对象）作为 inputParams 传入——与默认模板一致，无需自调。
// ⚠️ 不要在文件末尾再写 IIFE 去调 DfApp.plugin.performAction(performAction(JSON.parse(...)))：
//    生产库 gy_chajian_file 里 4 个在用在线插件，3 个都没有这段胶水（内容涉及发药上送、合理用药、
//    大模型质控、首次接诊收费等真实场景），只有 1 个是「默认模板+胶水」的未改动版本；两套机制并跑会重复执行。
