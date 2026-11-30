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
prepare_index = runpy.run_path(str(ROOT / "scripts/prepare-ph-search-index.py"))["prepare_index"]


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
                    actual = index.execute(
                        """SELECT p.slug FROM ph_fts JOIN ph p ON ph_fts.rowid = p.id
                        WHERE ph_fts MATCH ? AND instr(p.searchable, ?) > 0 ORDER BY ph_fts.rowid LIMIT 5""",
                        (f'"{normalized}"', normalized),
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


if __name__ == "__main__":
    unittest.main()
