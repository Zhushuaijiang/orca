"""152 运行期取证的 DB 辅助（凭据只进内存，不回显）。

用法:
  python3 db-152.py state <yizhuzxid>            # 执行记录可退数量等关键列
  python3 db-152.py mx <原执行id>                # 该原记录下的退药执行记录与申请单明细
  python3 db-152.py snapshot <yizhuzxid>         # 保存实验前快照到 snapshot.json
  python3 db-152.py reset <yizhuzxid>            # 按快照还原原记录，删除本实验新增的退药记录/申请单
  python3 db-152.py dryrun                       # 可写性探测（事务回滚）
"""
import json
import os
import re
import sys
from pathlib import Path

import psycopg2

ENV_MD = os.environ.get(
    "DFHIS_ENV_MD",
    os.path.expanduser("~/.claude/skills/dfhis-company-environment/references/company-environment/本地152开发环境.md"),
)
HERE = Path(__file__).resolve().parent
SNAPSHOT = HERE / "snapshot.json"


def conn():
    text = Path(ENV_MD).read_text()
    line = next(l for l in text.splitlines() if "postgresql地址" in l)
    parts = [p.strip().replace("\\_", "_") for p in line.split("|") if p.strip()]
    hostport, user, password = parts[1], parts[2], parts[3]
    host, port = hostport.split(":")
    return psycopg2.connect(host=host, port=int(port), dbname="df_his", user=user, password=password, connect_timeout=6)


def state(cur, zx_ids):
    cur.execute(
        """select yizhuzxid, yiciyl, ketuisl, dangqianzt, zhixingbz, tingzhutybz, lingyaodh, yuanlingydh,
                  zuixiaodwyl, zuixiaodwktsl, to_char(xiugaisj,'YYYY-MM-DD HH24:MI:SS.MS') as xiu
           from df_lc_zhuyuan.yz_yizhuzx where yizhuzxid = any(%s) order by yizhuzxid""",
        (zx_ids,),
    )
    rows = [dict(zip([c.name for c in cur.description], row)) for row in cur.fetchall()]
    print(json.dumps(rows, ensure_ascii=False, indent=1, default=str))
    return rows


def mx(cur, yuan_id):
    cur.execute(
        """select z.yizhuzxid, z.yiciyl, z.ketuisl, z.dangqianzt, z.zhixingbz, z.lingyaodh, z.yuanlingydh,
                  m.shenqingdmxid, m.shenqingdid, m.shenqingsl, m.fayaobz
           from df_lc_zhuyuan.yz_yizhuzx z
           left join df_yaokufang.yf_yizhusqdmx m on m.yizhuzxid = z.yizhuzxid
           where z.yuanyizzxid = %s order by z.yizhuzxid desc limit 10""",
        (yuan_id,),
    )
    rows = [dict(zip([c.name for c in cur.description], row)) for row in cur.fetchall()]
    print(json.dumps(rows, ensure_ascii=False, indent=1, default=str))
    return rows


def main():
    cmd = sys.argv[1]
    cn = conn()
    cn.autocommit = False
    cur = cn.cursor()
    try:
        if cmd == "dryrun":
            cur.execute("begin")
            cur.execute("update df_lc_zhuyuan.yz_yizhuzx set ketuisl=ketuisl where yizhuzxid=%s returning ketuisl", (sys.argv[2],))
            print("update-allowed", cur.fetchone())
            cn.rollback()
            return
        if cmd == "state":
            state(cur, sys.argv[2].split(","))
            cn.commit()
            return
        if cmd == "mx":
            mx(cur, sys.argv[2])
            cn.commit()
            return
        if cmd == "snapshot":
            rows = state(cur, [sys.argv[2]])
            cur.execute("select yizhuzxid from df_lc_zhuyuan.yz_yizhuzx where yuanyizzxid=%s", (sys.argv[2],))
            existing_returns = [r[0] for r in cur.fetchall()]
            SNAPSHOT.write_text(json.dumps({"yuan": rows, "existingReturns": existing_returns}, ensure_ascii=False, indent=1, default=str))
            print("existingReturns", existing_returns)
            cn.commit()
            return
        if cmd == "reset":
            snap = json.loads(SNAPSHOT.read_text())
            yuan = snap["yuan"][0]
            cur.execute(
                """update df_lc_zhuyuan.yz_yizhuzx set ketuisl=%s, dangqianzt=%s, zhixingbz=%s, tingzhutybz=%s,
                          lingyaodh=%s, yuanlingydh=%s, zuixiaodwktsl=%s where yizhuzxid=%s""",
                (yuan["ketuisl"], yuan["dangqianzt"], yuan["zhixingbz"], yuan["tingzhutybz"],
                 yuan["lingyaodh"], yuan["yuanlingydh"], yuan["zuixiaodwktsl"], yuan["yizhuzxid"]),
            )
            cur.execute("select yizhuzxid from df_lc_zhuyuan.yz_yizhuzx where yuanyizzxid=%s", (yuan["yizhuzxid"],))
            new_returns = [r[0] for r in cur.fetchall() if r[0] not in snap["existingReturns"]]
            for rid in new_returns:
                cur.execute("select shenqingdmxid, shenqingdid from df_yaokufang.yf_yizhusqdmx where yizhuzxid=%s", (rid,))
                sqds = cur.fetchall()
                for mxid, sqdid in sqds:
                    cur.execute("delete from df_yaokufang.yf_yizhusqdfjsf where shenqingdid=%s", (sqdid,))
                    cur.execute("delete from df_yaokufang.yf_yizhusqdmx where shenqingdmxid=%s", (mxid,))
                    cur.execute("delete from df_yaokufang.yf_yizhusqd where shenqingdid=%s", (sqdid,))
                cur.execute("delete from df_lc_zhuyuan.yz_yizhuzx where yizhuzxid=%s", (rid,))
            cn.commit()
            print("reset-done", new_returns)
            state(cur, [yuan["yizhuzxid"]])
            return
        raise SystemExit("unknown command: " + cmd)
    except Exception:
        cn.rollback()
        raise
    finally:
        cur.close()
        cn.close()


if __name__ == "__main__":
    main()
