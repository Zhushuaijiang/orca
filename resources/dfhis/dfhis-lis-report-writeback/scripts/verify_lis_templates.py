#!/usr/bin/env python3
"""Self-test & payload/fuzzy-match helper for dfhis-lis-report-writeback skill."""
import json
import os
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(SCRIPT_DIR)
PSCHECK_PATH = os.path.expanduser('~/.agents/skills/todesk-remote-terminal/scripts/pscheck.py')


def extract_first_json_object(text, start_at):
    """Python equivalent of Extract-FirstJsonObject in lis_report_triage_probe.ps1:
    df-sapi logs `报告入参` as `JSON(dtoYjJianYanBg) + JSON(requestHeaders)` concatenated back-to-back."""
    open_idx = text.find('{', start_at)
    if open_idx < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    for i in range(open_idx, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
                continue
            if ch == '\\':
                esc = True
                continue
            if ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
            continue
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                return text[open_idx:i + 1]
    return None


def filter_active_reports_for_sqd(items, target_sqd_id):
    """Exact token membership inside comma-separated shenQingDId + jianYanZt==1 + empty quXiaoSj."""
    hits = []
    for item in items:
        parts = [p.strip() for p in str(item.get('shenQingDId', '')).split(',') if p.strip()]
        if (
            target_sqd_id in parts
            and str(item.get('jianYanZt', '')) == '1'
            and not str(item.get('quXiaoSj') or '').strip()
        ):
            hits.append(item)
    return hits


def run_selftest(as_json=False):
    # 1. Test concatenated payload + headers JSON extraction (`报告入参:{dto}{headers}`)
    log_line = (
        '2026-11-29 10:22:34.708 INFO JianYanController - 报告入参:'
        '{"baoGaoDanId":"BG01","jianYanSqdId":"1001,1002","jianYanBgMxList":[{"shiYanXmId":"X1","jianYanJg":"{normal}"}]}'
        '{"Authorization":"Bearer secret","Host":"192.168.80.1"}'
    )
    marker = '报告入参'
    extracted = extract_first_json_object(log_line, log_line.index(marker) + len(marker))
    parsed = json.loads(extracted)
    assert parsed['baoGaoDanId'] == 'BG01'
    assert 'Authorization' not in extracted

    # 2. Test multi-application comma-string membership (prevents substring false positive & exact-match miss)
    mock_reports = [
        {'jiLuId': 'R1', 'shenQingDId': '1001,1002,1003', 'jianYanZt': 1, 'quXiaoSj': None},
        {'jiLuId': 'R2', 'shenQingDId': '10010,2002', 'jianYanZt': 1, 'quXiaoSj': None},
        {'jiLuId': 'R3', 'shenQingDId': '1002', 'jianYanZt': 0, 'quXiaoSj': '2026-11-29 11:00:00'},
    ]
    assert [r['jiLuId'] for r in filter_active_reports_for_sqd(mock_reports, '1001')] == ['R1']
    assert [r['jiLuId'] for r in filter_active_reports_for_sqd(mock_reports, '1002')] == ['R1']
    assert filter_active_reports_for_sqd(mock_reports, '9999') == []

    # 3. Verify all bundled PS 5.1 templates pass pscheck.py
    tpl_dir = os.path.join(SKILL_DIR, 'templates')
    ps_files = sorted(os.path.join(tpl_dir, f) for f in os.listdir(tpl_dir) if f.endswith('.ps1'))
    assert len(ps_files) >= 2, 'Expected at least 2 .ps1 templates'
    r = subprocess.run([sys.executable, '-I', PSCHECK_PATH, *ps_files], capture_output=True, text=True)
    if r.returncode != 0:
        raise AssertionError(f'pscheck.py failed: {r.stdout} {r.stderr}')

    res = {'ok': True, 'templatesVerified': len(ps_files)}
    if as_json:
        print(json.dumps(res))
    else:
        print(f'SELFTEST_OK {json.dumps(res)}')
    return 0


if __name__ == '__main__':
    as_json = '--json' in sys.argv
    sys.exit(run_selftest(as_json=as_json))
