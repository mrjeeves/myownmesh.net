#!/usr/bin/env python3
"""Write a public, aggregate-only status snapshot for the hosted MyOwnMesh venue."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

STEP = 30 * 60
DAY = 48 * STEP
# The signaling daemon logs its own summary every five minutes.
FRESH = 6 * 60
ANSI = re.compile(r"\x1b\[[0-9;]*m")
HEARTBEAT = re.compile(
    r"signaling: relay activity connections=(\d+) rooms=(\d+) events_relayed=(\d+)\b"
)


def history(lines, end):
    """Keep only the last heartbeat at or just before each half-hour boundary."""
    points = {}
    for line in lines:
        row = json.loads(line)
        stamp = int(row["__REALTIME_TIMESTAMP"]) // 1_000_000
        slot = end - (end - stamp) // STEP * STEP
        if not end - DAY - STEP <= slot <= end or slot - stamp > FRESH:
            continue
        match = HEARTBEAT.search(ANSI.sub("", row.get("MESSAGE", "")))
        if match:
            points[slot] = (stamp, row.get("_SYSTEMD_INVOCATION_ID"), *map(int, match.groups()))

    samples = []
    for slot in range(end - DAY, end + 1, STEP):
        if slot not in points:
            samples.append(None)
            continue
        stamp, run, connections, rooms, total = points[slot]
        previous = points.get(slot - STEP)
        # A restart can put the new counter above or below the previous value.
        # Never bridge restarts, missing reads, or irregular intervals.
        events = None
        if (previous and run and previous[1] == run and total >= previous[4]
                and abs(stamp - previous[0] - STEP) <= 60):
            events = total - previous[4]
        samples.append(dict(connections=connections, rooms=rooms, events=events))
    return samples


def snapshot(status, lines, now):
    services = {name: status[name]["running"] is True for name in ("signaling", "turn", "turn_tls")}
    samples = history(lines, now)
    # Live gauges are available even at first boot before a journal entry exists.
    activity = status["signaling"].get("activity")
    if services["signaling"] and activity is not None:
        latest = samples[-1]
        samples[-1] = dict(
            connections=int(activity["connections"]),
            rooms=int(activity["rooms"]),
            events=latest["events"] if latest else None,
        )
    else:
        samples[-1] = None
    return dict(checkedAt=now, services=services, samples=samples)


def collect():
    now = int(time.time())
    status = subprocess.check_output(
        ["myownmesh", "ctl", "services", "status"], text=True, timeout=10
    )
    # Read only the daemon's aggregate heartbeats. Never serialize the input
    # records, the raw control response, or journal metadata to the web root.
    journal = subprocess.run([
        "journalctl", "--user", "-u", "myownmesh.service", "-q", "--no-pager",
        "--since", f"@{now - DAY - 3 * STEP}", "--grep=signaling: relay activity",
        "--output=json", "--output-fields=MESSAGE,_SYSTEMD_INVOCATION_ID",
    ], capture_output=True, text=True, timeout=15)
    if journal.returncode != 0 and (journal.returncode != 1 or journal.stderr):
        journal.check_returncode()
    return snapshot(json.loads(status)["status"], journal.stdout.splitlines(), now)


def write_snapshot(path, payload):
    # Replace in place only after a successful read. Old snapshots age out in the UI.
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
            tmp = Path(f.name)
            json.dump(payload, f, separators=(",", ":"), allow_nan=False)
        tmp.chmod(0o644)
        os.replace(tmp, path)
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: sample.py OUTPUT.json (or - for stdout)")
    data = collect()
    if sys.argv[1] == "-":
        print(json.dumps(data))
    else:
        write_snapshot(Path(sys.argv[1]), data)
