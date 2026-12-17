#!/usr/bin/env python3
"""Run with the target image's Python; compare .pyc code objects to staged sources.
Input JSON: {"files":[{"source":"...","runtime":"/app/app/...py","sha256":"..."}]}
No import of application modules, database access, or source output is performed.
"""
import argparse
import hashlib
import importlib.util
import json
import marshal
import os
from pathlib import Path
import sys


def verify(files):
    checked = []
    for item in files:
        source = Path(item["source"])
        runtime = Path(item["runtime"])
        if not runtime.is_absolute() or runtime.suffix != ".py" or ".." in runtime.parts:
            raise ValueError("Runtime must be an absolute .py path")
        data = source.read_bytes()
        if hashlib.sha256(data).hexdigest() != item["sha256"]:
            raise ValueError("Staging hash changed: " + source.name)
        pyc = Path(str(runtime) + "c")
        if not pyc.exists():
            pyc = Path(importlib.util.cache_from_source(str(runtime)))
        raw = pyc.read_bytes()
        if raw[:4] != importlib.util.MAGIC_NUMBER or len(raw) < 16:
            raise ValueError("Python runtime/bytecode mismatch: " + runtime.name)
        if not os.access(pyc, os.R_OK):
            raise ValueError("Bytecode is not readable by current runtime UID")
        expected = compile(data, str(runtime), "exec", dont_inherit=True, optimize=0)
        if marshal.loads(raw[16:]) != expected:
            raise ValueError("Runtime code differs from source: " + str(runtime))
        checked.append(str(runtime))
    if not checked:
        raise ValueError("No runtime files were verified")
    return {"codeObjectsVerified": len(checked), "pythonMinor": f"{sys.version_info.major}.{sys.version_info.minor}"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(json.loads(args.manifest.read_text())["files"])))


if __name__ == "__main__":
    main()
