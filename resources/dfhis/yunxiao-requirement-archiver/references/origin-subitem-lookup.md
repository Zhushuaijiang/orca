# 客户诉求（ORIGIN）与子项需求台账盘查

## 适用场景

用户给出一批 `ORIGIN-*` 原始诉求（常见形式是截图或一段编号清单），要求列出每个诉求对应的子项需求，以及状态、负责人、参与者、紧急程度等，形成表格。这是只读盘点，不写云效、不改状态。

## 空间与编号

| 角色 | 空间 | spaceId | 编号 | 工作项类型 |
|---|---|---|---|---|
| 原始诉求 | HIS客户需求反馈 | `861cf73fff19343cb479aca872` | `ORIGIN-*` | 客户诉求 |
| 子项需求 | 云HIS项目 | `ef1714938822a5e4090b6229c7` | `DFHIS-*` | 产品类需求 / 缺陷 |

组织 ID：`64cc7343a0c93ee7446892d5`。

## 关系口径（2026-10-22 实测）

- 子项归属以 `DFHIS.parentId` 为准，它等于 ORIGIN 的**内部 id**（24 位十六进制），不是 `ORIGIN-11330` 这种编号。实测 ORIGIN-11330 内部 id `342e5ffcdea4765548284053bb`，与 DFHIS-32739 的 `parentId` 完全一致。
- 原始诉求侧另有 `list_workitem_relation_records(relationType="SUB")` 关系记录。关系表和 `parentId` 是两套数据：SUB 作补充来源，归属校验以 `parentId` 为准，两边取并集后按 DFHIS 编号去重。SUB 为空时不要直接下结论"无子项"，再用 `parentId` 核一遍。
- 原始诉求与子项状态各自流转，不同步。实测 ORIGIN-11330 与 DFHIS-32739 标题相同，但负责人分别为杨燕、杜萍；状态也可能一个是"已测试"、另一个是"开发测试"。两层状态、负责人都要报，不能互相推断。

## 错误做法

1. **按标题相似度归子项。** 在云HIS项目里搜"医技执行""费用类型""批量自费"，会返回 DFHIS-30482、DFHIS-29685、DFHIS-21274 等历史无关需求；它们的 `parentId` 指向别的记录。标题像不等于有父子关系。
2. **把 `parentId: "EMPTY_VALUE"` 当有效 id。** 这是 MCP 搜索接口对空父项的哨兵值，等价于没有父项。
3. **只报子项、不报原始诉求。** 用户问的是"原始需求所对应的子项"，原始诉求自身状态/负责人/紧急程度同样是交付内容。
4. **用猜的 organizationId。** 传错组织会返回 `403 The current user is not in the organization`，报错文案不会提示是 id 错。固定用 `get_current_organization_info` 返回值或 `run_direct_archive.DEFAULT_ORGANIZATION_ID`。

## 正确做法

1. 逐个 `get_work_item` 取 ORIGIN：内部 `id`、`status.displayName`、`assignedTo.name`、`participants[].name`、`creator.name`，以及自定义字段。
2. 子项双源并集：
   - `list_workitem_relation_records(organizationId, workItemId=ORIGIN, relationType="SUB")`，对每个 `resourceId` 再 `get_work_item`。
   - `search_workitems` 在云HIS项目按客户关键词 + 时间窗捞近期项，只保留 `parentId == ORIGIN 内部 id` 的记录。实测参数：
     ```json
     {"category":"Req,Bug","spaceId":"ef1714938822a5e4090b6229c7","subject":"巩留","createdAfter":"2026-10-10","perPage":40}
     ```
     客户名在标题里有"巩留医共体 / 巩留县医共体 / 巩留人民医院 / 巩留人民"等变体，关键词取最短公共前缀（如"巩留"），不要用完整客户名。
3. 两个来源都没命中就写"未建子项"，不要拿相似标题顶替；一个 ORIGIN 对应多个子项时展开多行。
4. 字段口径：
   - `优先级 / 事务优先级 / 客户 / 系统` 在 `customFieldValues` 里按 `fieldName` 精确匹配后取 `values[].displayValue`，**不在顶层字段**。
   - 负责人 `assignedTo.name`；参与者 `participants[].name`，可能与负责人同名。
   - 迭代 `sprint.name`，未排期时为 null。
5. 表格列建议：原始诉求 | 原始状态 | 原始负责人 | 子项需求 | 子项类型 | 子项状态 | 负责人 | 参与者 | 优先级 | 迭代 | 备注。

## 调用配方

原生 `mcp__yunxiao__*` 工具可用时直接调用；需要批量循环或原生路由异常时，复用归档脚本的直连客户端（与归档脚本共用 token 读取逻辑，避免另写一套）：

```python
import os, sys, json
from pathlib import Path
for _cand in [
    Path.cwd() / ".agents/skills/yunxiao-requirement-archiver/scripts",
    Path.home() / ".agents/skills/yunxiao-requirement-archiver/scripts",
]:
    if _cand.is_dir():
        sys.path.insert(0, str(_cand))
        break
import run_direct_archive as R

cfg = R.load_dfhis_config()
token = os.environ.get("YUNXIAO_ACCESS_TOKEN", "").strip() or cfg.get("yunxiaoAccessToken", "")
client = R.YunxiaoMcp(R.DEFAULT_MCP_URL, token, 120)
client.initialize()
org = R.DEFAULT_ORGANIZATION_ID
_rid = [100]

def call(name, args):
    _rid[0] += 1
    return client.call_tool(name, args, _rid[0])

def cf(item, name):
    for f in item.get("customFieldValues") or []:
        if f.get("fieldName") == name:
            return "，".join(str(v.get("displayValue")) for v in f.get("values") or [])
    return ""

def slim(it):
    return {
        "sn": it.get("serialNumber"),
        "id": it.get("id"),
        "subject": it.get("subject"),
        "type": (it.get("workitemType") or {}).get("name"),
        "status": (it.get("status") or {}).get("displayName"),
        "owner": (it.get("assignedTo") or {}).get("name"),
        "participants": [p.get("name") for p in it.get("participants") or []],
        "priority": cf(it, "优先级"),
        "ywpriority": cf(it, "事务优先级"),
        "sprint": (it.get("sprint") or {}).get("name"),
        "parentId": it.get("parentId"),
        "space": (it.get("space") or {}).get("name"),
    }

origin = call("get_work_item", {"organizationId": org, "workItemId": "ORIGIN-11330"})
subs = R.normalize_list(call("list_workitem_relation_records",
                             {"organizationId": org, "workItemId": "ORIGIN-11330", "relationType": "SUB"}))
recent = R.normalize_list(call("search_workitems",
    {"organizationId": org, "page": 1, "perPage": 40, "category": "Req,Bug",
     "spaceId": "ef1714938822a5e4090b6229c7", "subject": "巩留", "createdAfter": "2026-10-10"}))
by_parent = [x for x in recent if str(x.get("parentId") or "") == str(origin.get("id") or "")]
```

`parentId == "EMPTY_VALUE"` 与空值一样视为未关联。`search_workitems` 的 `subject` 是模糊搜索，命中后仍需按 `parentId` 过滤，不能直接采用。
