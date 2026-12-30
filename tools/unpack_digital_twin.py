"""Unpack a prebuilt Digital Twin update into a private staging directory."""

import argparse
from pathlib import Path, PurePosixPath
import shutil
import tarfile


def unpack(source, destination):
    with tarfile.open(source, "r:gz") as archive:
        members = {}
        size = 0
        for member in archive:
            path = PurePosixPath(member.name)
            if (path.is_absolute() or ".." in path.parts or not path.parts
                    or "\\" in member.name or ":" in member.name
                    or path.as_posix() != member.name.rstrip("/") or path in members
                    or not (member.isfile() or member.isdir())):
                raise ValueError(f"Unsafe Digital Twin payload entry: {member.name}")
            if (path.parts[:2] != ("www", "digital-twin")
                    and not (path.parts[0] == "wheels"
                             and (len(path.parts) == 1 and member.isdir()
                                  or len(path.parts) == 2 and member.isfile() and path.suffix == ".whl"))):
                raise ValueError(f"Unexpected Digital Twin payload entry: {member.name}")
            members[path] = member
            size += member.size
            if len(members) > 512 or size > 512 * 1024 * 1024:
                raise ValueError("Digital Twin payload exceeds its size limit.")
        index = members.get(PurePosixPath("www/digital-twin/index.html"))
        if not index or not index.isfile() or not index.size or not any(
                path.suffix == ".whl" and path.parts[0] == "wheels" for path in members):
            raise ValueError("Digital Twin payload is missing its viewer or Python wheels.")
        for path in members:
            if any(parent in members and not members[parent].isdir() for parent in path.parents):
                raise ValueError(f"Digital Twin payload has a non-directory parent: {path}")
        for path, member in members.items():
            target = destination.joinpath(*path.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as incoming, target.open("xb") as outgoing:
                    shutil.copyfileobj(incoming, outgoing)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        unpack(args.source, args.destination)
    except (ValueError, OSError, tarfile.TarError) as error:
        parser.exit(1, f"Digital Twin update: {error}\n")
