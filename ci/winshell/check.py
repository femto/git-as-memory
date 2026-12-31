"""Print one RESULT line comparing a stored memory's content to the expected Chinese text.

Usage: python check.py <label> <repo> <type/id>
The expected text lives in expected.py as escapes so no shell or script-file encoding touches it.
"""
import json
import subprocess
import sys

from expected import EXPECTED

label, repo, key = sys.argv[1:4]
memory_type, memory_id = key.split("/", 1)
spec = f"refs/git-as-memory/memory/v1:memories/{memory_type}/{memory_id}/memory.json"
result = subprocess.run(["git", "-C", repo, "show", spec], capture_output=True)
if result.returncode:
    print(f"RESULT {label}: FAIL not stored ({result.stderr.decode('utf-8', 'replace').strip()})")
    sys.exit(0)
content = json.loads(result.stdout.decode("utf-8"))["content"]
verdict = "PASS" if content.rstrip("\r\n") == EXPECTED else "FAIL"
print(f"RESULT {label}: {verdict} stored={ascii(content)}")
