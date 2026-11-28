#!/usr/bin/env python3
"""Slice a single driver shift from the full Drivee hackathon CSV dataset.

Reads large CSV files (feed_snapshots.csv, orders.csv, smart_notifications.csv, etc.)
in chunks to stay within memory limits, and writes a compact shift directory in the
same UTF-8 comma-separated CSV format.

Supports --final-like mode which strips future/outcome columns that are absent
during the hackathon finale demo.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta
from pathlib import Path
from typing import Iterable

import pandas as pd

TS_FORMAT = "%Y-%m-%d %H:%M:%S"

FINAL_DROP_COLUMNS: dict[str, set[str]] = {
    "shifts.csv": {"rides", "earnings"},
    "feed_snapshots.csv": {"reaction_ts", "status"},
    "smart_notifications.csv": {"reaction_ts", "status"},
    "orders.csv": {"status", "final_price", "cancel_ts"},
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract a single shift (or time window) from full Drivee CSVs."
    )
    parser.add_argument(
        "--input-dir",
        type=Path,
        required=True,
        help="Directory containing full dataset CSV files.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        help="Directory where sliced CSV files will be written.",
    )
    parser.add_argument(
        "--shift-id",
        type=int,
        help="Target shift_id to extract.",
    )
    parser.add_argument(
        "--final-like",
        action="store_true",
        help=(
            "Remove future/outcome columns (reaction_ts, status, final_price, "
            "cancel_ts, rides, earnings) and omit bids.csv."
        ),
    )
    parser.add_argument(
        "--chunksize",
        type=int,
        default=200_000,
        help="Chunk size for streaming large CSV files (default: 200000).",
    )
    parser.add_argument(
        "--start-offset-min",
        type=float,
        default=0.0,
        help="Optional offset in minutes from shift_start (for cutting a 10-15 min demo).",
    )
    parser.add_argument(
        "--duration-min",
        type=float,
        default=None,
        help="Optional window length in minutes from start offset.",
    )
    parser.add_argument(
        "--include-zones",
        action="store_true",
        help="Also copy zone_distances.csv (and zone_demand.csv if present).",
    )
    parser.add_argument(
        "--list-shifts",
        type=int,
        default=0,
        metavar="N",
        help="Print first N shifts from shifts.csv and exit.",
    )
    return parser.parse_args()


def read_csv_chunks(path: Path, chunksize: int) -> Iterable[pd.DataFrame]:
    return pd.read_csv(
        path,
        dtype=str,
        keep_default_na=False,
        encoding="utf-8",
        chunksize=chunksize,
    )


def maybe_drop_final_columns(df: pd.DataFrame, filename: str, final_like: bool) -> pd.DataFrame:
    if not final_like:
        return df
    drop_cols = FINAL_DROP_COLUMNS.get(filename, set())
    cols_to_drop = [c for c in df.columns if c in drop_cols]
    return df.drop(columns=cols_to_drop) if cols_to_drop else df


def filter_by_time_window(
    df: pd.DataFrame,
    ts_col: str,
    win_start: datetime | None,
    win_end: datetime | None,
) -> pd.DataFrame:
    if df.empty or (win_start is None and win_end is None):
        return df
    parsed = pd.to_datetime(df[ts_col], format=TS_FORMAT, errors="coerce")
    mask = parsed.notna()
    if win_start is not None:
        mask &= parsed >= win_start
    if win_end is not None:
        mask &= parsed <= win_end
    return df.loc[mask]


def extract_order_ids_from_feed(feed_df: pd.DataFrame) -> set[str]:
    order_ids: set[str] = set()
    if feed_df.empty or "order_ids" not in feed_df.columns:
        return order_ids
    for raw in feed_df["order_ids"]:
        if not raw:
            continue
        for item in raw.split(";"):
            cleaned = item.strip()
            if cleaned:
                order_ids.add(cleaned)
    return order_ids


def write_csv(df: pd.DataFrame, path: Path) -> None:
    df.to_csv(path, index=False, encoding="utf-8", lineterminator="\n")


def list_shifts(shifts_path: Path, limit: int) -> None:
    df = pd.read_csv(
        shifts_path,
        dtype=str,
        keep_default_na=False,
        encoding="utf-8",
        nrows=limit,
    )
    print(df.to_string(index=False))


def main() -> None:
    args = parse_args()
    input_dir: Path = args.input_dir

    shifts_path = input_dir / "shifts.csv"
    if not shifts_path.exists():
        raise FileNotFoundError(f"shifts.csv not found in {input_dir}")

    if args.list_shifts > 0:
        list_shifts(shifts_path, args.list_shifts)
        return

    if args.shift_id is None or args.output_dir is None:
        raise ValueError("--shift-id and --output-dir are required unless --list-shifts is used.")

    output_dir: Path = args.output_dir
    output_dir.mkdir(parents=True, exist_ok=True)
    target_shift = str(args.shift_id)

    # 1. shifts.csv
    shift_parts: list[pd.DataFrame] = []
    for chunk in read_csv_chunks(shifts_path, args.chunksize):
        matched = chunk[chunk["shift_id"].str.strip() == target_shift]
        if not matched.empty:
            shift_parts.append(matched)

    if not shift_parts:
        raise ValueError(f"shift_id={target_shift} not found in {shifts_path}")

    shifts_df = pd.concat(shift_parts, ignore_index=True)
    shift_start_dt = datetime.strptime(shifts_df.iloc[0]["shift_start"], TS_FORMAT)

    win_start: datetime | None = None
    win_end: datetime | None = None
    if args.start_offset_min > 0 or args.duration_min is not None:
        win_start = shift_start_dt + timedelta(minutes=args.start_offset_min)
        if args.duration_min is not None:
            win_end = win_start + timedelta(minutes=args.duration_min)
        shifts_df.loc[shifts_df.index[0], "shift_start"] = win_start.strftime(TS_FORMAT)
        if win_end is not None and "shift_end" in shifts_df.columns:
            shifts_df.loc[shifts_df.index[0], "shift_end"] = win_end.strftime(TS_FORMAT)

    shifts_out = maybe_drop_final_columns(shifts_df, "shifts.csv", args.final_like)
    write_csv(shifts_out, output_dir / "shifts.csv")

    # 2. feed_snapshots.csv
    feed_path = input_dir / "feed_snapshots.csv"
    if not feed_path.exists():
        raise FileNotFoundError(f"feed_snapshots.csv not found in {input_dir}")

    feed_parts: list[pd.DataFrame] = []
    for chunk in read_csv_chunks(feed_path, args.chunksize):
        matched = chunk[chunk["shift_id"].str.strip() == target_shift]
        matched = filter_by_time_window(matched, "ts", win_start, win_end)
        if not matched.empty:
            feed_parts.append(matched)

    if feed_parts:
        feed_df = pd.concat(feed_parts, ignore_index=True)
    else:
        header_df = pd.read_csv(feed_path, dtype=str, keep_default_na=False, nrows=0)
        feed_df = header_df

    feed_order_ids = extract_order_ids_from_feed(feed_df)
    feed_out = maybe_drop_final_columns(feed_df, "feed_snapshots.csv", args.final_like)
    write_csv(feed_out, output_dir / "feed_snapshots.csv")

    # 3. smart_notifications.csv
    notif_path = input_dir / "smart_notifications.csv"
    if not notif_path.exists():
        raise FileNotFoundError(f"smart_notifications.csv not found in {input_dir}")

    notif_parts: list[pd.DataFrame] = []
    for chunk in read_csv_chunks(notif_path, args.chunksize):
        matched = chunk[chunk["shift_id"].str.strip() == target_shift]
        matched = filter_by_time_window(matched, "sent_ts", win_start, win_end)
        if not matched.empty:
            notif_parts.append(matched)

    if notif_parts:
        notif_df = pd.concat(notif_parts, ignore_index=True)
    else:
        header_df = pd.read_csv(notif_path, dtype=str, keep_default_na=False, nrows=0)
        notif_df = header_df

    notif_order_ids = (
        {oid.strip() for oid in notif_df["order_id"] if oid.strip()}
        if not notif_df.empty and "order_id" in notif_df.columns
        else set()
    )
    notif_out = maybe_drop_final_columns(notif_df, "smart_notifications.csv", args.final_like)
    write_csv(notif_out, output_dir / "smart_notifications.csv")

    # 4. orders.csv
    needed_order_ids = feed_order_ids | notif_order_ids
    orders_path = input_dir / "orders.csv"
    if not orders_path.exists():
        raise FileNotFoundError(f"orders.csv not found in {input_dir}")

    order_parts: list[pd.DataFrame] = []
    if needed_order_ids:
        for chunk in read_csv_chunks(orders_path, args.chunksize):
            matched = chunk[chunk["order_id"].str.strip().isin(needed_order_ids)]
            if not matched.empty:
                order_parts.append(matched)

    if order_parts:
        orders_df = pd.concat(order_parts, ignore_index=True).drop_duplicates(subset=["order_id"])
    else:
        header_df = pd.read_csv(orders_path, dtype=str, keep_default_na=False, nrows=0)
        orders_df = header_df

    orders_out = maybe_drop_final_columns(orders_df, "orders.csv", args.final_like)
    write_csv(orders_out, output_dir / "orders.csv")

    # 5. Optional bids.csv (only when NOT --final-like)
    bids_path = input_dir / "bids.csv"
    bids_count = 0
    if not args.final_like and bids_path.exists():
        bid_parts: list[pd.DataFrame] = []
        for chunk in read_csv_chunks(bids_path, args.chunksize):
            matched = chunk[chunk["shift_id"].str.strip() == target_shift]
            matched = filter_by_time_window(matched, "bid_ts", win_start, win_end)
            if not matched.empty:
                bid_parts.append(matched)
        if bid_parts:
            bids_df = pd.concat(bid_parts, ignore_index=True)
        else:
            bids_df = pd.read_csv(bids_path, dtype=str, keep_default_na=False, nrows=0)
        bids_count = len(bids_df)
        write_csv(bids_df, output_dir / "bids.csv")

    # 6. Optional zone reference tables
    if args.include_zones:
        for extra_name in ("zone_distances.csv", "zone_demand.csv"):
            extra_path = input_dir / extra_name
            if extra_path.exists():
                extra_df = pd.read_csv(extra_path, dtype=str, keep_default_na=False, encoding="utf-8")
                write_csv(extra_df, output_dir / extra_name)

    print(
        f"Prepared shift {target_shift} -> {output_dir} "
        f"(final_like={args.final_like}): "
        f"snapshots={len(feed_out)}, notifications={len(notif_out)}, "
        f"orders={len(orders_out)}, bids={bids_count}"
    )


if __name__ == "__main__":
    main()
