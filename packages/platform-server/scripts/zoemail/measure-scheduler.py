"""Offline dispatch fairness. No Docker, network, real credentials or worker launch."""
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch

from scheduler import LANES, schedule

with TemporaryDirectory() as temp:
    root = Path(temp)
    tenants, slots, rounds = 32, 4, 2
    counts = Counter()
    for i in range(tenants):
        directory = root / f"{i:032x}"
        directory.mkdir()
        (directory / "active").touch()
        for lane in LANES:
            (directory / (lane + ".env")).touch()
    calls = []
    started = perf_counter()
    for cycle in range(tenants * len(LANES) * rounds // slots):
        with patch("scheduler.time.time", return_value=10000 + 5 * cycle):
            assert schedule(root, slots, lambda *job: calls.append(job)) == slots
        counts.update(route for route, lane in calls[-slots:])
        totals = [counts[f"{i:032x}"] for i in range(tenants)]
        assert max(totals) - min(totals) <= 1
    elapsed = perf_counter() - started
    assert len(set(calls)) == tenants * len(LANES)
    assert set(Counter(calls).values()) == {rounds}
    print(f"virtual 5s ticks, synthetic dispatch, {tenants} tenants, {slots} slots, {len(LANES)} lanes")
    print(f"{len(calls)} dispatches, per tenant {min(totals)}..{max(totals)}, per lane per tenant {rounds}, max skew <=1, wall {elapsed:.3f}s")
