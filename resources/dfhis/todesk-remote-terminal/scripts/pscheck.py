#!/usr/bin/env python3
"""Local pre-flight checker for Windows PowerShell 5.1 scripts before sending via ToDesk.

Checks (no local pwsh required):
  1. UTF-8 without BOM, pure ASCII characters (ord <= 126) to prevent paste/encoding corruption
  2. Quote ('...', "...") and comment (#..., <#...#>) termination + bracket () {} [] balance
  3. Assignment to PowerShell automatic/reserved variables (case-insensitive, e.g. $matches/$Matches)
  4. Bare `exit` statement outside strings/comments (closes the remote interactive PowerShell window!)
  5. PowerShell 7+ null-coalescing `??` operator outside strings/comments (fails on PS 5.1)

Usage:
  python3 -I pscheck.py <script1.ps1> [script2.ps1 ...]
  python3 -I pscheck.py --selftest
"""
import re
import sys
sys.dont_write_bytecode = True
import tempfile
import os

AUTOMATIC = {
    'matches', 'args', 'input', 'pwd', 'error', 'home', 'pid', 'psversiontable',
    'null', 'true', 'false', 'foreach', 'switch', 'this', '_', 'sender',
    'eventargs', 'event', 'eventsubscriber', 'psitem', 'stacktrace', 'shellid',
    'ofs', 'consolefilename', 'lastexitcode', 'maximumhistorycount', 'pshome',
    'culture', 'uiculture', ' host'.strip(),
}


def strip_strings_and_comments(text, problems):
    """Return a masked copy of text (strings/comments replaced with spaces, newlines preserved)
    while recording quote/comment/bracket errors into `problems`."""
    i, n, line = 0, len(text), 1
    stack = []
    pairs = {')': '(', '}': '{', ']': '['}
    masked = []

    while i < n:
        c = text[i]
        if c == '\n':
            line += 1
            masked.append('\n')
            i += 1
        elif c == "'":
            masked.append(' ')
            j = i + 1
            while j < n:
                if text[j] == "'":
                    if j + 1 < n and text[j + 1] == "'":
                        masked.extend([' ', ' '])
                        j += 2
                        continue
                    masked.append(' ')
                    j += 1
                    break
                if text[j] == '\n':
                    problems.append(f'unterminated single-quoted string at line {line}')
                    break
                masked.append(' ')
                j += 1
            else:
                problems.append(f'unterminated single-quoted string at line {line}')
            i = j
        elif c == '"':
            masked.append(' ')
            j = i + 1
            while j < n:
                if text[j] == '`':
                    if j + 1 < n and text[j + 1] == '\n':
                        line += 1
                        masked.extend([' ', '\n'])
                    elif j + 1 < n:
                        masked.extend([' ', ' '])
                    else:
                        masked.append(' ')
                    j += min(2, n - j)
                    continue
                if text[j] == '"':
                    if j + 1 < n and text[j + 1] == '"':
                        masked.extend([' ', ' '])
                        j += 2
                        continue
                    masked.append(' ')
                    j += 1
                    break
                if text[j] == '\n':
                    problems.append(f'unterminated double-quoted string at line {line}')
                    break
                masked.append(' ')
                j += 1
            else:
                problems.append(f'unterminated double-quoted string at line {line}')
            i = j
        elif c == '<' and text[i:i + 2] == '<#':
            k = text.find('#>', i + 2)
            if k < 0:
                problems.append(f'unterminated block comment at line {line}')
                break
            segment = text[i:k + 2]
            line += segment.count('\n')
            masked.extend('\n' if ch == '\n' else ' ' for ch in segment)
            i = k + 2
        elif c == '#':
            k = text.find('\n', i)
            end = n if k < 0 else k
            masked.extend(' ' for _ in range(end - i))
            i = end
        else:
            if c in '({[':
                stack.append((c, line))
            elif c in ')}]':
                if not stack:
                    problems.append(f'unmatched closing {c} at line {line}')
                else:
                    o, ol = stack.pop()
                    if o != pairs[c]:
                        problems.append(f'mismatched {o} (line {ol}) closed by {c} at line {line}')
            masked.append(c)
            i += 1

    for o, ol in stack:
        problems.append(f'unclosed {o} opened at line {ol}')

    return ''.join(masked)


def check_text(raw_bytes):
    problems = []
    if raw_bytes[:3] == b'\xef\xbb\xbf':
        problems.append('UTF-8 BOM present (must be UTF-8 without BOM)')
    try:
        text = raw_bytes.decode('utf-8')
    except UnicodeDecodeError as exc:
        return [f'invalid UTF-8 encoding: {exc}']

    bad_lines = [
        idx + 1
        for idx, ln in enumerate(text.split('\n'))
        if any(ord(ch) > 126 and ch != '\r' for ch in ln)
    ]
    if bad_lines:
        problems.append(f'non-ASCII chars on lines {bad_lines[:20]} (use pure ASCII for PS 5.1 safety)')

    masked = strip_strings_and_comments(text, problems)

    for m in re.finditer(r'(?<![\w$])\$(?:script:|local:|private:)?(\w+)\s*(?:=|\+=|-=|\+\+|--)', masked):
        name = m.group(1).lower()
        if name in AUTOMATIC:
            ln = masked.count('\n', 0, m.start()) + 1
            problems.append(f'assignment to automatic/reserved variable ${m.group(1)} at line {ln}')

    for m in re.finditer(r'(?<![.\w$-])exit(?![\w-])', masked, flags=re.IGNORECASE):
        ln = masked.count('\n', 0, m.start()) + 1
        problems.append(f'bare `exit` at line {ln} will close the remote PowerShell window (use return/throw)')

    for m in re.finditer(r'\?\?', masked):
        ln = masked.count('\n', 0, m.start()) + 1
        problems.append(f'PS7 null-coalescing `??` at line {ln} is unsupported in Windows PowerShell 5.1')

    for m in re.finditer(r'&&|\|\|', masked):
        ln = masked.count('\n', 0, m.start()) + 1
        problems.append(f'PS7 pipeline chain `{m.group(0)}` at line {ln} is unsupported in Windows PowerShell 5.1 (use `;` or `if`)')

    return problems


def check_file(path):
    with open(path, 'rb') as f:
        return check_text(f.read())


def run_selftest():
    good = b"$ErrorActionPreference = 'Stop'\ntry {\n  $tsList = @('ok')\n  Write-Output ('COUNT=' + $tsList.Count)\n} catch {\n  Write-Output ('ERR L' + $_.InvocationInfo.ScriptLineNumber)\n}\nWrite-Output 'END'\n"
    assert check_text(good) == [], f'Expected good script to pass, got: {check_text(good)}'

    bad_cases = [
        (b'\xef\xbb\xbfWrite-Output 1\n', 'BOM'),
        ('Write-Output "中文"\n'.encode('utf-8'), 'non-ASCII'),
        (b'$matches = @()\n', 'automatic/reserved'),
        (b'if ($true) { exit 1 }\n', 'bare `exit`'),
        (b'if ($true) { $rc = 1 } exit $rc\n', 'bare `exit`'),
        (b'exit -1\n', 'bare `exit`'),
        (b'$x = $a ?? $b\n', 'null-coalescing'),
        (b'Write-Output 1 && Write-Output 2\n', 'pipeline chain'),
        (b'if ($true) { Write-Output "hi"\n', 'unclosed {'),
    ]
    for payload, expected in bad_cases:
        res = check_text(payload)
        assert any(expected in r for r in res), f'Expected {expected!r} in {res}'

    print(f'SELFTEST_OK (all {len(bad_cases) + 1} cases passed)')
    return 0


def main():
    if len(sys.argv) == 2 and sys.argv[1] == '--selftest':
        sys.exit(run_selftest())
    if len(sys.argv) < 2:
        print('Usage: python3 -I pscheck.py <script.ps1> [...] | --selftest', file=sys.stderr)
        sys.exit(2)

    rc = 0
    for p in sys.argv[1:]:
        if not os.path.isfile(p):
            print(f'FAIL {p}\n  - file not found')
            rc = 1
            continue
        problems = check_file(p)
        if problems:
            rc = 1
            print(f'FAIL {p}')
            for item in problems:
                print(f'  - {item}')
        else:
            print(f'OK   {p}')
    sys.exit(rc)


if __name__ == '__main__':
    main()
