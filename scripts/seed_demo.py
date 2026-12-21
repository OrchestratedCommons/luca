# SPDX-License-Identifier: Apache-2.0
"""Seed the demo DuckDB. Usage:
    python -m scripts.seed_demo --db results.duckdb --csv exports/locations.csv
    python -m scripts.seed_demo --db results.duckdb --synthetic
Reads no credentials; touches only the local DuckDB path.
--db defaults to config output.duckdb_path when omitted.
"""
import argparse
import sys
from pathlib import Path
from app.results.seed import seed_from_csv, seed_synthetic
from app.config import load_config

def main():
    parser = argparse.ArgumentParser(description="Seed the demo DuckDB")
    parser.add_argument("--db", help="Path to DuckDB file")
    parser.add_argument("--csv", help="Path to CSV file")
    parser.add_argument("--synthetic", action="store_true", help="Generate synthetic data")
    parser.add_argument("--list-id", default="demo-001", help="List ID")
    parser.add_argument("--list-name", default="Demo list", help="List name")
    parser.add_argument("--commodity", help="Commodity")
    
    args = parser.parse_args()
    
    # Determine DB path
    if args.db:
        db_path = args.db
    else:
        # Try to load from config
        try:
            config = load_config()
            db_path = config.output.duckdb_path
        except Exception:  # noqa: BLE001 - fall back to default DB path
            db_path = "results.duckdb"
    
    # Validate arguments
    if args.synthetic:
        if args.csv:
            print("Error: --csv and --synthetic are mutually exclusive", file=sys.stderr)
            return 1
        print(f"Generating synthetic data in {db_path}")
        seed_synthetic(db_path, list_id=args.list_id, list_name=args.list_name, n=278)
        print("Synthetic data generated successfully")
    elif args.csv:
        if not Path(args.csv).exists():
            print(f"Error: CSV file {args.csv} not found", file=sys.stderr)
            return 1
        print(f"Seeding from {args.csv} into {db_path}")
        seed_from_csv(db_path, args.csv, list_id=args.list_id, list_name=args.list_name, 
                     commodity=args.commodity)
        print("Data seeded successfully")
    else:
        parser.print_help()
        return 1
    
    return 0

if __name__ == "__main__":
    sys.exit(main())