import hashlib
import json
import runpy
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "tests/fixtures/ph/sample.parquet"
builder = runpy.run_path(str(ROOT / "scripts/prepare-ph-search-index.py"))
prepare_index = builder["prepare_index"]
export_d1_seed = builder["export_d1_seed"]


class ProductHuntSearchIndexTests(unittest.TestCase):
    def manifest(self, records, source=SOURCE):
        return {
            "sourceRecords": records,
            "revision": "fixture-release",
            "sourceUrl": "https://example.com/fixture.parquet",
            "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        }

    def test_preserves_provenance_detail_and_browser_order(self):
        with TemporaryDirectory() as directory, closing(duckdb.connect()) as browser:
            browser.read_parquet(str(SOURCE)).create_view("ph_products")
            record_count = browser.execute("SELECT count(*) FROM ph_products").fetchone()[0]
            manifest = self.manifest(record_count)
            output = Path(directory) / "ph.sqlite"
            receipt = prepare_index(SOURCE, output, manifest)
            self.assertEqual(receipt["records"], record_count)
            with closing(sqlite3.connect(output)) as index:
                self.assertEqual(
                    index.execute("SELECT revision, source_url, source_sha256, source_records FROM ph_export").fetchone(),
                    (manifest["revision"], manifest["sourceUrl"], manifest["sourceSha256"], record_count),
                )
                categories, source_url = index.execute(
                    "SELECT categories, producthunt_url FROM ph WHERE slug = ?", ("robomotion-rpa",)
                ).fetchone()
                self.assertIn("Automation tools", json.loads(categories))
                self.assertIn("producthunt.com", source_url)
                for term in ["automátion", "mótion", "nonexistentterm"]:
                    expected = browser.execute(
                        """SELECT slug FROM ph_products
                        WHERE contains(lower(strip_accents(concat_ws(' ', name, tagline, description))),
                            lower(strip_accents(?)))
                        ORDER BY lower(strip_accents(name)) ASC NULLS LAST, slug ASC LIMIT 5""",
                        [term],
                    ).fetchall()
                    normalized = browser.execute("SELECT lower(strip_accents(?))", [term]).fetchone()[0]
                    last = len(normalized) - 3
                    trigrams = (normalized[offset:offset + 3] for offset in (0, last // 2, last))
                    actual = index.execute(
                        """SELECT p.slug FROM ph_fts JOIN ph p ON ph_fts.rowid = p.id
                        WHERE ph_fts MATCH ? AND instr(p.searchable, ?) > 0 ORDER BY ph_fts.rowid LIMIT 5""",
                        (" AND ".join(f'"{trigram}"' for trigram in dict.fromkeys(trigrams)), normalized),
                    ).fetchall()
                    self.assertEqual(actual, expected, term)
                    self.assertEqual(bool(actual), term != "nonexistentterm")

    def test_refuses_mismatch_and_preserves_existing_destination(self):
        with TemporaryDirectory() as directory:
            output = Path(directory) / "ph.sqlite"
            with self.assertRaisesRegex(ValueError, "checksum"):
                prepare_index(SOURCE, output, {**self.manifest(0), "sourceSha256": "invalid"})
            with self.assertRaisesRegex(ValueError, "rows"):
                prepare_index(SOURCE, output, self.manifest(0))
            self.assertFalse(output.exists())
            output.write_bytes(b"existing data")
            with self.assertRaises(FileExistsError):
                prepare_index(SOURCE, output, self.manifest(0))
            self.assertEqual(output.read_bytes(), b"existing data")

    def test_d1_seed_rebuilds_index_and_publishes_verified_revision(self):
        with TemporaryDirectory() as directory, closing(duckdb.connect()) as browser:
            record_count = browser.execute("SELECT count(*) FROM read_parquet(?)", [str(SOURCE)]).fetchone()[0]
            manifest = self.manifest(record_count)
            indexed = Path(directory) / "ph.sqlite"
            seed = Path(directory) / "seed.sql"
            prepare_index(SOURCE, indexed, manifest)
            self.assertEqual(export_d1_seed(indexed, seed, manifest), seed.stat().st_size)
            with self.assertRaises(FileExistsError):
                export_d1_seed(indexed, seed, manifest)

            script = seed.read_text(encoding="utf-8")
            self.assertTrue(all(len(line) <= 90_000 for line in seed.read_bytes().splitlines()))
            before_promotion, activation = script.rsplit("INSERT INTO ph_export", maxsplit=1)
            with closing(sqlite3.connect(":memory:")) as restored, closing(sqlite3.connect(indexed)) as source:
                restored.executescript(before_promotion)
                self.assertEqual(restored.execute("SELECT count(*) FROM ph_export").fetchone()[0], 0)
                restored.executescript("INSERT INTO ph_export" + activation)
                for statement in [
                    "SELECT * FROM ph_export",
                    "SELECT * FROM ph ORDER BY id",
                    "SELECT * FROM ph_category ORDER BY category, product_id",
                    "SELECT rowid FROM ph_fts WHERE ph_fts MATCH 'aut' ORDER BY rowid",
                ]:
                    self.assertEqual(restored.execute(statement).fetchall(), source.execute(statement).fetchall())

                restored.execute("DELETE FROM ph_export")
                restored.execute("DELETE FROM ph_category WHERE product_id = (SELECT min(product_id) FROM ph_category)")
                restored.executescript("INSERT INTO ph_export" + activation)
                self.assertEqual(restored.execute("SELECT count(*) FROM ph_export").fetchone()[0], 0)

    def test_seed_literals_preserve_line_separators_without_splitting_statements(self):
        value = "Product's title\u2028Second line\u2029Another line\u0085More text\nTrailing line"
        literal = builder["sql_literal"](value)
        self.assertEqual(literal.splitlines(), [literal])
        with closing(sqlite3.connect(":memory:")) as database:
            self.assertEqual(database.execute(f"SELECT {literal}").fetchone()[0], value)


if __name__ == "__main__":
    unittest.main()
