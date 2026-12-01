# 云效常用联系人

本文件存储云效组织内常用联系人的用户 ID，避免每次都需要搜索。

**组织 ID**：`64cc7343a0c93ee7446892d5`

## 联系人列表

可分配人选与分流细则以 `yunxiao-contacts` 为唯一权威来源：
- **临床组**：麻利旺、陈体云、杨国栋、郭宏东（麻利旺在手需求较少，临床需求须及时纳入并优先倾斜压负载）。
- **禁止分配**：陆继勇、陈洁已离职；张诺、石振已不在组织名单；**王哲宏禁止分配需求，原应分给王哲宏的需求一律改分给刘淼和黄磊**；开发测试交接不得保留在竺帅江名下。

| 姓名 | userId（用于 update_work_item.assignedTo / participants） | memberId（用于组织管理 API） | 分组 / 说明 |
|------|------|------|------|
| 麻利旺 | `675fff813f05113b851b2136` | `676002c0593de6512aedaa17` | 临床组（当前需求少，优先倾斜分配） |
| 陈体云 | `665ffde22067c6f595f49ef1` | `665fff06e619f63d83e205cd` | 临床组 |
| 杨国栋 | `661d075301039df69676cc02` | `661d07537c94f98525259dc7` | 临床组 |
| 郭宏东 | `64f15a8ee7be53b98de4c821` | `64f15a8fdba61e96ebf64a99` | 临床组 |
| 刘淼 | `64f15a53b952f74d4f77277b` | `64f15a538c5fee5867617fad` | HIS开发（承接原王哲宏模块需求） |
| 黄磊 | `6414697c54d884946be620a1` | `64cca7d6bebb3e7debf546bd` | HIS开发（承接原王哲宏模块需求） |
| 张伟 | `64f142b638802a1c5ccd9e31` | `64f142b6dba61e96ebf64974` | HIS开发（打印机等模块） |
| 柯王成 | `64d32603409b0377e2262941` | `64d32603a0c93ee74468a84b` | HIS开发 |

## 其他已知用户

| 姓名 | userId | memberId | 备注 |
|------|------|------|------|
| 竺帅江 | `64f14341e7be53b98de143c1` | `64f14342dba61e96ebf6497c` | 管理员（开发测试交接不留其名下） |
| 杨燕 | `64f1473e38802a1c5cce965e` | `64f1473edba61e96ebf649ca` | 产品 |
| 王哲宏 | `64f2ab2d6052a37844a7f2c5` | `64f2ab2da42f1442323e01e0` | 禁止分配需求（改分刘淼/黄磊） |

## 使用方式

更新工作项负责人：
```python
updateWorkItemFields = {"assignedTo": "<userId>"}
```

添加参与者（开发测试单人自测流转须与 assignedTo 同一人且仅 1 人）：
```python
participants = ["<userId>"]
```

## 维护说明

- 新增联系人时，运行 `list_organization_members` 获取 `userId` 和 `memberId`
- `userId` 用于工作项操作（assignedTo / participants）
- `memberId` 用于组织管理 API（search / get member info）
- 两者不同，不可混用
