"""Create the scratch memory repo and a UTF-8 (no BOM, LF) input file under RUNNER_TEMP."""
import os
import subprocess
from pathlib import Path

from expected import EXPECTED, EXPECTED_MULTI

root = Path(os.environ["RUNNER_TEMP"])
repo = root / "mem"
repo.mkdir(exist_ok=True)
subprocess.run(["git", "init", "-q", str(repo)], check=True)
subprocess.run(["git", "-C", str(repo), "commit", "-q", "--allow-empty", "-m", "init"], check=True)
(root / "zh.md").write_bytes((EXPECTED + "\n").encode("utf-8"))
# For passing the text as an argument from a shell variable without typing it into the script.
(root / "zh-arg.txt").write_bytes(EXPECTED.encode("utf-8"))
(root / "memory-note.md").write_bytes(EXPECTED_MULTI.encode("utf-8"))
print(f"repo={repo}")
