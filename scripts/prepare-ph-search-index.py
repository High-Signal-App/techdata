"""Build a local SQLite search index from the pinned public Product Hunt export."""

# /// script
# requires-python = ">=3.12"
# dependencies = ["duckdb==1.5.1"]
# ///

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb

PUBLICATION = Path(__file__).resolve().parents[1] / "src/generated/ph-publication.json"

SCHEMA = """
CREATE TABLE ph_export (
    revision TEXT NOT NULL,
    source_url TEXT NOT NULL,
    source_sha256 TEXT NOT NULL,
    source_records INTEGER NOT NULL
);
CREATE TABLE ph (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE CHECK (trim(slug) <> ''),
    name TEXT,
    tagline TEXT,
    description TEXT,
    website_url TEXT,
    categories TEXT NOT NULL,
    producthunt_url TEXT,
    searchable TEXT NOT NULL
);
CREATE TABLE ph_category (
    category TEXT NOT NULL,
    product_id INTEGER NOT NULL,
    has_website INTEGER NOT NULL,
    PRIMARY KEY (category, product_id)
) WITHOUT ROWID;
"""

ORDERED_SOURCE_QUERY = """
SELECT slug, name, tagline, description, website_url,
    CAST(to_json(coalesce(categories, [])) AS VARCHAR), producthunt_url,
    lower(strip_accents(concat_ws(' ', name, tagline, description)))
FROM read_parquet(?)
ORDER BY lower(strip_accents(name)) ASC NULLS LAST, slug ASC
"""


def prepare_index(source: Path, output: Path, manifest: dict) -> dict:
    if output.exists():
        raise FileExistsError(output)
    with source.open("rb") as input_file:
        if hashlib.file_digest(input_file, "sha256").hexdigest() != manifest["sourceSha256"]:
            raise ValueError("Product Hunt export checksum does not match the publication manifest")

    with TemporaryDirectory(prefix=".ph-search-", dir=output.parent) as staging:
        target = Path(staging) / "index.sqlite"
        with closing(duckdb.connect(config={"threads": 2})) as parquet, closing(sqlite3.connect(target)) as index:
            index.executescript(SCHEMA)
            rows = parquet.execute(ORDERED_SOURCE_QUERY, [str(source)])
            found = 0
            # Match the browser's default display order so FTS can stop at the page limit.
            # Assign explicit rowids to keep that order stable across copies and imports.
            while batch := rows.fetchmany(5000):
                index.executemany(
                    "INSERT INTO ph (id, slug, name, tagline, description, website_url, categories, producthunt_url, searchable)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    ((row_id, *row) for row_id, row in enumerate(batch, found + 1)),
                )
                found += len(batch)
            if found != manifest["sourceRecords"]:
                raise ValueError(f"Expected {manifest['sourceRecords']} Product Hunt rows, got {found}")
            index.execute(
                "INSERT INTO ph_category "
                "SELECT DISTINCT c.value, p.id, coalesce(trim(p.website_url), '') <> '' "
                "FROM ph p, json_each(p.categories) c WHERE c.type = 'text'"
            )
            index.execute("CREATE INDEX ph_category_website ON ph_category (category, has_website, product_id)")
            index.execute(
                "CREATE VIRTUAL TABLE ph_fts USING fts5("
                "searchable, content='ph', content_rowid='rowid', tokenize='trigram')"
            )
            index.execute("INSERT INTO ph_fts(ph_fts) VALUES ('rebuild')")
            index.execute(
                "INSERT INTO ph_export VALUES (?, ?, ?, ?)",
                (manifest["revision"], manifest["sourceUrl"], manifest["sourceSha256"], found),
            )
            index.commit()
        output.hardlink_to(target)

    return {"records": found, "revision": manifest["revision"], "bytes": output.stat().st_size}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="The pinned public Product Hunt Parquet export")
    parser.add_argument("output", type=Path, help="New SQLite file in an existing directory")
    options = parser.parse_args()
    manifest = json.loads(PUBLICATION.read_text(encoding="utf-8"))
    print(json.dumps(prepare_index(options.source, options.output, manifest)))


if __name__ == "__main__":
    main()
