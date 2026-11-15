"""Where v1 keeps what is expensive to rebuild between runs. Standard library only: `app.api.publish`
imports this even when the rest of app/api/v1 cannot be imported.

    .venv/bin/python -m app.api.v1.paths      # prints this checkout's cache folder
"""
from __future__ import annotations

import hashlib
import os
import stat
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]          # the repository this code runs from


def cache_base() -> Path:
    """The per-user cache folder: EARNINGS_CACHE_DIR, else ~/Library/Caches/earnings on macOS, else
    $XDG_CACHE_HOME/earnings (default ~/.cache/earnings). Never inside a repository."""
    env = os.environ.get("EARNINGS_CACHE_DIR")
    if env:
        return Path(env)
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / "earnings"
    return Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "earnings"


def cache_dir(root: Path | None = None) -> Path:
    """This checkout's own cache folder: `cache_base()/<repo name>-<hash of the repository root>`.

    The row-count record, the last-good v1 copy and the surface grid describe one checkout's files. Keyed
    by the root, a run from another checkout (a branch worktree with fewer rows, the deploy mirror) can
    neither trip this one's guards nor overwrite its last-good copy."""
    root = Path(root or ROOT).resolve()
    return cache_base() / f"{root.name}-{hashlib.sha256(str(root).encode()).hexdigest()[:12]}"



MARKER = "root.txt"


def touch(root: Path | None = None) -> Path:
    """Create this checkout's cache folder and note which checkout it belongs to (`root.txt`), so
    `prune` can tell when that checkout is gone. Called by every writer; cheap and idempotent."""
    root = Path(root or ROOT).resolve()
    folder = cache_dir(root)
    folder.mkdir(parents=True, exist_ok=True)
    marker = folder / MARKER
    if not marker.exists():
        marker.write_text(str(root) + "\n")
    return folder


REMOVABLE_ROOTS = ("/Volumes", "/mnt", "/media", "/run/media")      # where external and network volumes are mounted


def _removable(root: Path) -> bool:
    """True when `root` lies under a folder where volumes come and go. Such a path can be a volume that is
    not mounted right now, and an unmounted volume's folder may have been written to, so nothing under it is
    ever called gone."""
    return any(Path(r) in root.parents for r in REMOVABLE_ROOTS)


def _gone(root: Path) -> bool:
    """True only when `root` is certainly deleted. All of these must hold:
      * it does not exist (an error other than "not found" is unknown, not gone);
      * its parent directory exists and can be read (so the nearest existing ancestor is the parent;
        a vanished parent is probably an unmounted volume);
      * that parent is not a mount point, and `root` is not under /Volumes, /mnt, /media or /run/media
        (`REMOVABLE_ROOTS`): a volume that is mounted here today is the one whose files may be offline;
      * the parent is not empty. The empty folder an unmounted volume leaves behind has an existing parent
        and a missing root just as a deleted checkout does, and the two cannot be told apart, so a parent
        with nothing in it is ambiguous and the cache is kept. (A folder whose only checkout was deleted
        keeps its cache folder until something else lives beside it, or until it is deleted by hand.)
    When in doubt, keep."""
    try:
        os.stat(root)
        return False                                         # it exists
    except (FileNotFoundError, NotADirectoryError):
        pass
    except OSError:
        return False                                         # cannot tell
    try:
        if not stat.S_ISDIR(os.stat(root.parent).st_mode):
            return False                                     # parent is not a directory
        if os.path.ismount(root.parent) or _removable(root):
            return False                                     # the checkout's volume, which may be offline
        with os.scandir(root.parent) as entries:
            return any(True for _ in entries)                # something else lives there: the checkout is gone, not the volume
    except OSError:
        return False                                         # parent missing or unreadable: probably an unmounted volume


def prune(base: Path | None = None) -> list[Path]:
    """Delete the cache folders of checkouts that no longer exist; returns what was removed.

    A folder is only deleted when ALL hold: it carries a `root.txt` naming an absolute path, its name is
    exactly the folder `cache_dir` computes for that path (so a stray or edited marker cannot point at a
    folder it does not own), and that checkout is certainly gone (`_gone`). Folders without a valid
    marker, this checkout's own folder and anything else under the base are left alone. About 2.4 MB per
    checkout (the grid, the last-good copy and the record); to clear one by hand, delete its folder
    (`python -m app.api.v1.paths` prints this checkout's)."""
    import shutil
    base = base or cache_base()
    own = cache_dir()
    removed = []
    try:
        folders = [p for p in base.iterdir() if p.is_dir() and p != own]
    except OSError:
        return removed
    for folder in folders:
        try:
            text = (folder / MARKER).read_text().strip()
            root = Path(text)
            if (text and root.is_absolute() and cache_dir(root).name == folder.name and _gone(root)):
                shutil.rmtree(folder)
                removed.append(folder)
        except (OSError, ValueError):
            continue
    return removed


if __name__ == "__main__":
    print(cache_dir())
