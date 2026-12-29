"""Run on the clean Arena frontend branch: python3 apply-frontend.py /path/to/frontend-release.zip."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


root = Path(git('rev-parse', '--show-toplevel')).resolve()
require(root == Path.cwd(), 'Run at the frontend repository root')
require(git('rev-parse', 'HEAD') == '17b80b96a7df3da76c0e03c99d4c3ae2027c129a', 'Wrong frontend baseline')
require(not git('status', '--porcelain'), 'Use a clean checkout')
package = Path(sys.argv[1]); require(sha(package.read_bytes()) == '1c615cef36883582369a52c01b05856fd8b4f513ce606e47a6a1d5d14b94afff', 'Incorrect release package')
with ZipFile(package) as z:
    manifest = json.loads(z.read('manifest.json'))
    for name, record in manifest.items():
        path = root / name
        require(path.resolve() == path and path.is_relative_to(root) and '.git' not in path.parts, 'Unsafe path')
        before = sha(path.read_bytes()) if path.exists() else None
        require(before == record['before'] and sha(z.read('files/' + name)) == record['after'], 'Source mismatch: ' + name)
    for name in manifest:
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(z.read('files/' + name))
print(f'Applied {len(manifest)} verified frontend files; no publication performed.')
