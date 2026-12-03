"""Build a local SQLite search index from the pinned public Product Hunt export."""

# /// script
# requires-python = ">=3.12"
# dependencies = ["duckdb==1.5.1"]
# ///

import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb

PUBLICATION = Path(__file__).resolve().parents[1] / "src/generated/ph-publication.json"
D1_STATEMENT_BYTES = 90_000
FTS_ROWS_PER_STATEMENT = 1_000
SQL_LINE_BREAK = re.compile(r"[\x00\n\r\v\f\x1c-\x1e\x85\u2028\u2029]")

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
    searchable_override TEXT,
    searchable TEXT GENERATED ALWAYS AS (
        coalesce(searchable_override, lower(coalesce(name, '') ||
            CASE WHEN name IS NOT NULL AND tagline IS NOT NULL THEN ' ' ELSE '' END ||
            coalesce(tagline, '') ||
            CASE WHEN (name IS NOT NULL OR tagline IS NOT NULL) AND description IS NOT NULL
                THEN ' ' ELSE '' END ||
            coalesce(description, '')))
    ) VIRTUAL
);
CREATE TABLE ph_category (
    category TEXT NOT NULL,
    product_id INTEGER NOT NULL,
    has_website INTEGER NOT NULL,
    PRIMARY KEY (category, product_id)
) WITHOUT ROWID;
"""
CATEGORY_INDEX = "CREATE INDEX ph_category_website ON ph_category (category, has_website, product_id)"
FTS_SCHEMA = (
    "CREATE VIRTUAL TABLE ph_fts USING fts5("
    "searchable, content='ph', content_rowid='rowid', tokenize='trigram', detail=none, columnsize=0)"
)
PRODUCT_INSERT_COLUMNS = "id, slug, name, tagline, description, website_url, categories, producthunt_url, searchable_override"

ORDERED_SOURCE_QUERY = """
WITH products AS (
    SELECT slug, name, tagline, description, website_url, categories, producthunt_url,
        concat_ws(' ', name, tagline, description) AS search_text
    FROM read_parquet(?)
)
SELECT slug, name, tagline, description, website_url,
    CAST(to_json(coalesce(categories, [])) AS VARCHAR), producthunt_url,
    CASE WHEN lower(strip_accents(search_text)) <>
        translate(search_text, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
        THEN lower(strip_accents(search_text)) END
FROM products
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
                    f"INSERT INTO ph ({PRODUCT_INSERT_COLUMNS})"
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
            index.execute(CATEGORY_INDEX)
            index.execute(FTS_SCHEMA)
            index.execute("INSERT INTO ph_fts(ph_fts) VALUES ('rebuild')")
            index.execute(
                "INSERT INTO ph_export VALUES (?, ?, ?, ?)",
                (manifest["revision"], manifest["sourceUrl"], manifest["sourceSha256"], found),
            )
            index.commit()
        output.hardlink_to(target)

    return {"records": found, "revision": manifest["revision"], "bytes": output.stat().st_size}


def sql_literal(value):
    if value is None:
        return "NULL"
    if isinstance(value, int):
        return str(value)
    if SQL_LINE_BREAK.search(value):
        # Keep the SQL portable and one statement per line even for multiline source text.
        return f"CAST(X'{value.encode('utf-8').hex()}' AS TEXT)"
    return "'" + value.replace("'", "''") + "'"


def write_inserts(destination, table, rows):
    prefix = f"INSERT INTO {table} VALUES ".encode("utf-8")
    payload = bytearray(prefix)
    for row in rows:
        item = ("(" + ",".join(map(sql_literal, row)) + ")").encode("utf-8")
        if len(prefix) + len(item) + 2 > D1_STATEMENT_BYTES:
            raise ValueError(f"A {table} row exceeds the D1 SQL statement budget")
        if len(payload) + len(item) + 3 > D1_STATEMENT_BYTES:
            destination.write(payload + b";\n")
            payload = bytearray(prefix)
        if len(payload) > len(prefix):
            payload.extend(b",")
        payload.extend(item)
    if len(payload) > len(prefix):
        destination.write(payload + b";\n")


def export_d1_seed(index_path: Path, output: Path, manifest: dict):
    if output.exists():
        raise FileExistsError(output)
    source = (manifest["revision"], manifest["sourceUrl"], manifest["sourceSha256"], manifest["sourceRecords"])
    uri = index_path.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as index, TemporaryDirectory(dir=output.parent) as staging:
        metadata = index.execute("SELECT * FROM ph_export").fetchall()
        if metadata != [source]:
            raise ValueError("SQLite index metadata does not match the public publication")
        category_count = index.execute("SELECT count(*) FROM ph_category").fetchone()[0]
        staged = Path(staging) / "seed.sql"
        with staged.open("wb") as sql:
            for definition in SCHEMA.strip().rstrip(";").split(";"):
                sql.write((" ".join(definition.split()) + ";\n").encode("utf-8"))
            write_inserts(sql, "ph", index.execute(f"SELECT {PRODUCT_INSERT_COLUMNS} FROM ph ORDER BY id"))
            write_inserts(sql, "ph_category", index.execute("SELECT * FROM ph_category"))
            sql.write(f"{CATEGORY_INDEX};\n{FTS_SCHEMA};\n".encode("utf-8"))
            for lower in range(0, manifest["sourceRecords"], FTS_ROWS_PER_STATEMENT):
                upper = lower + FTS_ROWS_PER_STATEMENT
                sql.write(
                    f"INSERT INTO ph_fts (rowid, searchable) SELECT id, searchable FROM ph WHERE id > {lower} AND id <= {upper};\n"
                    .encode("utf-8")
                )
            values = ",".join(map(sql_literal, source))
            sql.write(b"INSERT INTO ph_fts(ph_fts, rank) VALUES ('integrity-check', 1);\n")
            # The Worker only serves an imported index after this readiness row is present.
            sql.write(
                f"INSERT INTO ph_export SELECT {values} "
                f"WHERE (SELECT count(*) FROM ph) = {manifest['sourceRecords']} "
                f"AND (SELECT count(*) FROM ph_category) = {category_count};\n".encode("utf-8")
            )
        output.hardlink_to(staged)
    return output.stat().st_size


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="The pinned public Product Hunt Parquet export")
    parser.add_argument("output", type=Path, help="New SQLite file in an existing directory")
    parser.add_argument("--d1-sql", type=Path, help="Also write a new SQL file for a fresh D1 database")
    options = parser.parse_args()
    manifest = json.loads(PUBLICATION.read_text(encoding="utf-8"))
    receipt = prepare_index(options.source, options.output, manifest)
    if options.d1_sql:
        receipt["d1SqlBytes"] = export_d1_seed(options.output, options.d1_sql, manifest)
    print(json.dumps(receipt))


if __name__ == "__main__":
    main()
