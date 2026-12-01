---
name: dfhis-muying-tongbu-ruyuanrq
description: 排障 DFHIS 母婴（新生儿）同步误写字段、病案新生儿病历生成报"出生日期不可晚于入院日期"卡"生成中"时使用。覆盖婴儿入院日期恒等于出生日期口径、updateBingRenXx 母婴同步循环、分床/转科兄弟入口遗留、费用类别性质联动参数。来源 DFHIS-32516（2026-09-19 新安县）。触发词：母婴同步、新生儿入院日期、ruyuanrq、出生日期不可晚于入院日期、病历生成中、updateBingRenXx、muQinZyId。
---

# 母婴同步字段口径

## 权威口径

**婴儿入院日期恒等于出生日期**（建档写入 + 婴儿自身修改病案首页时强制回正）。任何给婴儿住院记录写 ruyuanrq 的同步逻辑都是错的。

## 缺陷与修复（DFHIS-32516）

- df-mic-jj-zhuyuan `BingRenXxApplicationServiceImpl.updateBingRenXx`（住院收费-修改患者资料）母婴同步循环误把母亲 ruyuanrq 写入婴儿住院记录 → 婴儿出生日期晚于入院日期 → 病案管理新生儿病历生成报「出生日期不可晚于入院日期」并卡"生成中"。
- 修复 = 删除该行赋值（d6d5002c，hotfix-DFHIS-32516）。
- **遗留兄弟入口**：`BingRenXxServiceImpl` 分床/转科母婴同转仍含入院日期同步，未收口——碰到母婴字段同步类需求先 grep 这两处。
- 参数「住院档案_婴儿费用类别性质是否跟随母亲修改」控制费用类别性质联动。
- 历史脏数据不回刷，现场按口径修正数据后再生成病历。

## 关联技能

- 母婴费用行同步（muQinZyId 关联口径）：`dfhis-ruyuanzb-zhuanyuan-feiyongrq`。
- 入科科室一致性域：`dfhis-admission-dept-consistency`。
