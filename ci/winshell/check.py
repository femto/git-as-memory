"""Print one RESULT line comparing a stored memory's content to the expected Chinese text.

Usage: python check.py <label> <repo> <type/id> [multi]
With "multi", compare to EXPECTED_MULTI exactly and require source.md to hold DOC_SOURCE.
The expected text lives in expected.py as escapes so no shell or script-file encoding touches it.
"""
import json
import subprocess
import sys

from expected import DOC_SOURCE, EXPECTED, EXPECTED_MULTI

label, repo, key = sys.argv[1:4]
multi = sys.argv[4:5] == ["multi"]
memory_type, memory_id = key.split("/", 1)
spec = f"refs/git-as-memory/memory/v1:memories/{memory_type}/{memory_id}/memory.json"
result = subprocess.run(["git", "-C", repo, "show", spec], capture_output=True)
if result.returncode:
    print(f"RESULT {label}: FAIL not stored ({result.stderr.decode('utf-8', 'replace').strip()})")
    sys.exit(0)
content = json.loads(result.stdout.decode("utf-8"))["content"]
if multi:
    source = subprocess.run(["git", "-C", repo, "show", spec.replace("memory.json", "source.md")], capture_output=True)
    ok = content == EXPECTED_MULTI and DOC_SOURCE in source.stdout.decode("utf-8", "replace")
else:
    ok = content.rstrip("\r\n") == EXPECTED
print(f"RESULT {label}: {'PASS' if ok else 'FAIL'} stored={ascii(content)}")
