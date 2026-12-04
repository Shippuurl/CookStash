import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from app import db
from app.main import app, require_member


class MaterialWorkflowTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        with_db = patch.object(db, "DB_PATH", Path(sandbox.name) / "studio.db")
        with_db.start()
        self.addCleanup(with_db.stop)
        # Optionally check migrations against a SQLite backup of a pre-upgrade workspace.
        if fixture := os.getenv("STUDIO_TEST_FIXTURE"):
            import sqlite3
            with sqlite3.connect(f"file:{fixture}?mode=ro", uri=True) as old, sqlite3.connect(db.DB_PATH) as new:
                old.backup(new)
        app.dependency_overrides[require_member] = lambda: {"id": "test", "name": "Test"}
        self.addCleanup(app.dependency_overrides.pop, require_member)
        self.api = self.enterContext(TestClient(app))
        self.base = "/studio/api"
        boards = {}
        for label, qty in [("main", 2), ("wheel", 1)]:
            board = self.post("/boards", {"name": "Test " + label, "revision": "QA"})
            response = self.api.put(self.base + "/boards/" + board["id"] + "/bom", json={
                "baseVersionId": None, "lines": [{"lcscCode": "C133065", "qtyPerBoard": qty, "designator": "J1", "name": "Test", "footprint": "-"}],
            })
            self.assertEqual(response.status_code, 200, response.text)
            boards[board["id"]] = 1
        self.board = next(iter(boards))
        self.kit = {"boards": boards}
        self.post("/bom/item", {"lcscCode": "C133065", "name": "Test stock", "mpn": "QA", "quantity": 1})

    def post(self, path, data):
        result = self.api.post(self.base + path, json=data)
        self.assertEqual(result.status_code, 200, result.text)
        return result.json()

    def stock(self, code):
        with db.get_conn() as conn:
            return conn.execute("SELECT COALESCE(SUM(quantity),0) FROM bom_items WHERE lcsc_code=?", (code,)).fetchone()[0]

    def upload(self, code, qty, batch="", filename="parts.csv"):
        raw = f"嘉立创编号,补料数量,存放位置\n{code},{qty},柜A\n"
        return self.api.post(self.base + "/bom/upload-csv", data={"batch_ref": batch},
                             files={"file": (filename, raw.encode())})

    def purchase(self, qty):
        exported = self.post("/procurement/export-shortage", self.kit)
        row = next(i for i in exported["items"] if i["lcscCode"] == "C133065")
        path = "/procurement/" + row["id"]
        response = self.api.patch(self.base + path, json={"status": "已确认采购", "orderQty": qty})
        self.assertEqual(response.status_code, 200)
        return path

    def test_versions_and_duplicate_designators(self):
        path = self.base + "/boards/" + self.board
        text = "嘉立创编号,数量,位号\nC133065,2,X1\nC133065,1,X2\n"
        versions = self.api.get(path + "/bom-versions").json()
        uploaded = self.api.post(path + "/bom-csv", files={"file": ("custom.csv", text.encode())})
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        db.init_db()
        db.init_db()
        after = self.api.get(path + "/bom-versions").json()
        self.assertEqual(len(after), len(versions) + 1)
        boards = self.api.get(self.base + "/boards").json()
        board = next(b for b in boards if b["id"] == self.board)
        self.assertEqual(board["bomVersion"], "custom")
        self.assertEqual(board["totalLines"], 2)
        self.assertEqual([l["qtyPerBoard"] for l in board["materialLines"]], [3])
        plan = self.post("/material-plan", {"boards": {self.board: 1}})
        self.assertEqual(plan[0]["short"], 2)
        self.assertEqual(self.api.post(path + "/build", json={"qty": 1}).status_code, 400)
        self.upload("C133065", 2)
        build = self.post("/boards/" + self.board + "/build", {"qty": 1})
        self.assertEqual(build["totalDeductedUnits"], 3)
        self.assertEqual(build["board"]["recentBuilds"][0]["bomVersionId"], after[0]["id"])
        self.assertEqual(self.stock("C133065"), 0)

    def test_grid_edit_conflict_validation_and_empty_board(self):
        board = self.post("/boards", {"name": "grid", "revision": "A"})
        path = self.base + "/boards/" + board["id"]
        self.assertIsNone(board["bomVersionId"])
        line = {"lcscCode": " c133065 ", "qtyPerBoard": 2, "designator": "J1", "name": "A,B", "footprint": ""}
        payload = {"lines": [line, {**line, "designator": "J2"}], "baseVersionId": None}
        saved = self.api.put(path + "/bom", json=payload).json()["board"]
        self.assertEqual(saved["materialLines"][0]["qtyPerBoard"], 4)
        self.assertEqual(len(saved["bomPreview"]), 2)
        self.assertEqual(self.api.put(path + "/bom", json=payload).status_code, 409)
        payload["baseVersionId"] = saved["bomVersionId"]
        self.assertEqual(self.api.put(path + "/bom", json=payload).json()["board"]["bomVersionId"], saved["bomVersionId"])
        for bad in ({"lcscCode": " "}, {"qtyPerBoard": 0}, {"qtyPerBoard": 1.5}):
            response = self.api.put(path + "/bom", json={**payload, "lines": [{**line, **bad}]})
            self.assertIn(response.status_code, (400, 422))
        self.assertEqual(len(self.api.get(path + "/bom-versions").json()), 1)
        self.assertEqual(self.api.put(path + "/bom", json={**payload, "lines": []}).json()["board"]["totalLines"], 0)
        self.assertEqual(self.stock("C133065"), 1)

    def test_jlc_history_preserves_cache_receipt_and_zero_stock(self):
        code = "C990001"
        self.post("/bom/item", {"lcscCode": code, "mpn": "QA", "name": "Quote", "quantity": 3})
        path = self.base + "/price-history/" + code
        self.assertEqual(self.api.get(path).json(), [])
        with db.get_conn() as conn:
            conn.execute("""UPDATE bom_items SET sync_status='synced', jlc_updated_at='2026-01-01 09:00',
                         jlc_stock=10, unit_price=8, currency='CNY', price_tiers_json='[{"qty":1,"price":2}]'
                         WHERE lcsc_code=?""", (code,))
            conn.execute("""INSERT INTO price_history VALUES
                         ('receipt', ?, 'QA', 1, 'USD', 4, 'order_restock', '2026-01-02 09:00')""", (code,))
        points = self.api.get(path).json()
        self.assertEqual([(p["source"], p["unitPrice"]) for p in points], [("order_restock", 1), ("jlc_cache", 2)])

        quote = {"unit_price": 1, "source": "lcsc_sync", "currency": "USD", "jlc_stock": 4, "price_tiers": [{"qty": 1, "price": 1}],
                 "moq": 1, "min_increment": 1, "updated_at": "2026-01-02 09:00", "sync_status": "synced"}
        with patch("app.main.fetch_jlc_part_quote", return_value=quote):
            self.post("/jlc/sync", {"lcscCodes": [code]})
            self.post("/jlc/sync", {"lcscCodes": [code]})
        points = self.api.get(path).json()
        self.assertEqual([(p["source"], p["unitPrice"]) for p in points],
                         [("lcsc_sync", 1), ("order_restock", 1), ("jlc_sync", 2)])
        quote.update(unit_price=0, jlc_stock=0, price_tiers=[], sync_status="stale")
        with patch("app.main.fetch_jlc_part_quote", return_value=quote):
            self.post("/jlc/sync", {"lcscCodes": [code]})
        latest = self.api.get(path).json()[0]
        self.assertEqual((latest["source"], latest["unitPrice"], latest["jlcStock"]), ("lcsc_sync", 0, 0))

    def test_board_only_part_live_search_stock_history_and_outage(self):
        import sqlite3
        import time
        import httpx
        from app import catalog
        code, model = "C51940118", "XY-SM04B-GHS-TB"
        local = db.DB_PATH.parent / "components.sqlite"
        with sqlite3.connect(local) as conn:
            conn.execute("""CREATE TABLE components (lcsc, mfr_part, manufacturer, package,
                         category, subcategory, description, image)""")
        self.enterContext(patch.object(catalog, "CATALOG", local))
        board = self.post("/boards", {"name": "Demand only", "revision": "A"})
        response = self.api.put(self.base + "/boards/" + board["id"] + "/bom", json={
            "baseVersionId": None, "lines": [{"lcscCode": code, "name": model, "qtyPerBoard": 2,
                                             "designator": "J5A,J5B", "footprint": "SMD"}]})
        self.assertEqual(response.status_code, 200)
        def insight():
            return next(r for r in self.api.get(self.base + "/boards/market-insights").json()
                        if r["boardId"] == board["id"])
        self.assertEqual(insight()["marketUnknownCount"], 1)
        self.assertEqual(insight()["marketOosCount"], 0)
        self.assertIsNone(insight()["singleBoardCostCny"])
        quote = {"jlc_stock": 77100, "unit_price": 0.0594, "currency": "USD", "source": "lcsc_sync",
                 "moq": 10, "min_increment": 1, "updated_at": "2026-11-28 10:25:00", "sync_status": "synced",
                 "price_tiers": [{"qty": 10, "price": 0.0594}], "details": {"lcsc": code, "model": model}}
        with patch("app.main.fetch_jlc_part_quote", return_value=quote) as fetch:
            for term in (model.lower(), code.lower()):
                matches = self.api.get(self.base + "/catalog", params={"q": term}).json()
                self.assertEqual([(r["lcsc"], r["quote"]["stock"]) for r in matches], [(code, 77100)])
            details = self.api.get(self.base + "/catalog/" + code).json()
            self.assertEqual(details["quote"]["tiers"], quote["price_tiers"])
            self.assertEqual(details["model"], model)
            points = self.api.get(self.base + "/price-history/" + code + "?refresh=true").json()
            self.assertEqual([(p["jlcStock"], p["currency"]) for p in points], [(77100, "USD")])
            self.assertEqual(fetch.await_count, 1)
        known = insight()
        self.assertTrue(known["marketCanBuild"])
        self.assertEqual(known["marketQuotes"][code]["jlcStock"], 77100)
        self.assertEqual(known["localBuildable"], 0)
        with db.get_conn() as conn:
            conn.execute("UPDATE supplier_parts SET observed_at=? WHERE lcsc_code=?", (time.time() - 3600, code))
        with patch("app.main.fetch_jlc_part_quote", side_effect=httpx.ConnectError("offline")):
            self.assertEqual(self.api.get(self.base + "/catalog/" + code).json()["quote"]["stock"], 77100)
            self.assertEqual(self.api.get(self.base + "/catalog?q=C99987654").status_code, 503)
        quote.update(jlc_stock=0, unit_price=0, price_tiers=[], sync_status="stale")
        with patch.dict(os.environ, {"STUDIO_ORDER_DIR": "/orders"}), patch("app.main.fetch_jlc_part_quote", return_value=quote) as fetch:
            self.post("/jlc/sync", {})
            self.assertIn(code, {args.args[0] for args in fetch.await_args_list})
        known = insight()
        self.assertEqual((known["marketUnknownCount"], known["marketOosCount"]), (0, 1))
        self.assertEqual(known["marketQuotes"][code]["jlcStock"], 0)
        with db.get_conn() as conn:
            for table in ("stock_receipts", "bom_items", "purchase_requests"):
                self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {table} WHERE lcsc_code=?", (code,)).fetchone()[0], 0)

    def test_personal_stock_adjustments(self):
        item = self.post("/bom/item", {"lcscCode": "QA-1", "mpn": "QA", "name": "Test", "quantity": 10})
        history = self.base + "/bom/item/" + item["id"] + "/adjustments"
        damaged = {"reason": "损坏", "expectedQuantity": 10, "quantity": 3, "note": "引脚断裂"}
        path = history + "/" + str(uuid4())
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.api.put(path, json=damaged), range(2)))
        self.assertEqual([r.json()["quantity"] for r in results], [7, 7])
        self.assertEqual(self.api.put(path, json={**damaged, "quantity": 1}).status_code, 409)
        self.assertEqual(self.api.put(history + "/" + str(uuid4()), json=damaged).status_code, 409)
        for qty in (8, -1, 1.5, True, 0):
            invalid = self.api.put(history + "/" + str(uuid4()), json={
                "reason": "遗失", "expectedQuantity": 7, "quantity": qty,
            })
            self.assertIn(invalid.status_code, (400, 422))
        self.assertEqual(len(self.api.get(history).json()), 1)
        for reason, before, qty, after in [("遗失", 7, 1, 6), ("盘点", 6, 0, 0), ("盘点", 0, 12, 12)]:
            response = self.api.put(history + "/" + str(uuid4()), json={
                "reason": reason, "expectedQuantity": before, "quantity": qty,
            })
            self.assertEqual(response.json()["quantity"], after)
            self.assertEqual(response.json()["jlc"], item["jlc"])
        records = self.api.get(history).json()
        self.assertEqual([r["afterQty"] for r in records], [12, 0, 6, 7])
        self.assertEqual(records[-1]["note"], "引脚断裂")
        self.assertEqual(self.stock("QA-1"), 12)

    def test_personal_stock_ownership_and_conflicting_edits(self):
        line = self.upload("QA-OWN", 5, "test-1").json()["items"][0]
        history = self.base + "/bom/item/" + line["id"] + "/adjustments"
        change = {"reason": "遗失", "expectedQuantity": 5, "quantity": 2}
        app.dependency_overrides[require_member] = lambda: {"id": "other", "name": "Other", "isAdmin": True}
        self.assertEqual(self.api.put(history + "/" + str(uuid4()), json=change).status_code, 403)
        self.assertEqual(self.api.get(history).status_code, 403)
        other = self.upload("QA-OWN", 2, "test-2").json()["items"][0]
        self.assertEqual((other["ownerId"], other["quantity"]), ("other", 2))
        self.assertNotEqual(other["id"], line["id"])
        app.dependency_overrides[require_member] = lambda: {"id": "test", "name": "Test"}
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(lambda _: self.api.put(history + "/" + str(uuid4()), json=change).status_code, range(2)))
        self.assertEqual(sorted(statuses), [200, 409])
        self.assertEqual(self.stock("QA-OWN"), 5)
        self.assertEqual(len(self.api.get(history).json()), 1)

    def test_shared_parts_and_export(self):
        plan = self.post("/material-plan", self.kit)
        shared = next(i for i in plan if i["lcscCode"] == "C133065")
        self.assertEqual((shared["need"], shared["stock"], shared["short"]), (3, 1, 2))
        exported = self.post("/procurement/export-shortage", self.kit)
        self.assertEqual({i["lcscCode"]: i["shortageQty"] for i in exported["items"]},
                         {i["lcscCode"]: i["short"] for i in plan if i["short"]})
        self.assertEqual(self.post("/procurement/export-shortage", self.kit)["added"], 0)

    def test_concurrent_file_retries_and_separate_deliveries(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            responses = list(pool.map(lambda _: self.upload("C133065", 10), range(4)))
        self.assertTrue(all(r.status_code == 200 for r in responses))
        self.assertEqual(sum(r.json()["totalQtyAdded"] for r in responses), 10)
        self.assertTrue(self.upload("C133065", 10, filename="renamed.csv").json()["duplicate"])
        self.assertEqual(self.upload("C133065", 10, "second").json()["totalQtyAdded"], 10)
        self.assertEqual(self.stock("C133065"), 21)
        self.assertEqual(self.upload("C133065", 20, "second").status_code, 409)
        self.assertEqual(self.stock("C133065"), 21)

    def test_link_partial_receipts_in_both_orders(self):
        path = self.purchase(4)
        def receive(batch, qty):
            return self.api.post(self.base + path + "/receive", json={
                "quantity": qty, "location": "柜A", "batchRef": batch,
            })
        self.upload("C133065", 2, "A")
        self.assertEqual(receive("A", 2).json()["receivedQty"], 2)
        self.assertEqual(receive("over", 3).status_code, 409)
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda _: receive("B", 2), range(3)))
        self.assertTrue(all(r.json()["status"] == "已到货" for r in results))
        self.assertTrue(self.upload("C133065", 2, "B").json()["duplicate"])
        self.assertEqual(self.stock("C133065"), 5)
        self.assertEqual(self.api.delete(self.base + path).status_code, 409)

    def test_confirmed_supply_is_not_ordered_again(self):
        self.purchase(1)
        export = self.post("/procurement/export-shortage", self.kit)
        pending = next(i for i in export["items"] if i["lcscCode"] == "C133065")
        self.assertEqual((pending["shortageQty"], pending["orderQty"]), (2, 1))
        self.upload("C133065", 2, "other-supply")
        self.post("/procurement/export-shortage", self.kit)
        rows = self.api.get(self.base + "/procurement").json()
        self.assertFalse(any(i["id"] == pending["id"] for i in rows))

    def test_legacy_mark_arrived(self):
        path = self.purchase(2)
        for _ in range(2):
            result = self.api.patch(self.base + path, json={"status": "已到货"})
            self.assertEqual(result.json()["receivedQty"], 2)
        self.assertEqual(self.stock("C133065"), 3)

    def test_batch_delete_procurement(self):
        path = self.base + "/boards/" + self.board
        csv_text = "嘉立创编号,数量,位号\nC133065,3,U1\nC14663,5,R1\nC86018,4,C1\n"
        self.assertEqual(
            self.api.post(path + "/bom-csv", files={"file": ("multi.csv", csv_text.encode())}).status_code,
            200,
        )
        exported = self.post("/procurement/export-shortage", self.kit)
        by_code = {r["lcscCode"]: r["id"] for r in exported["items"]}
        id1, id2, id3 = by_code["C133065"], by_code["C14663"], by_code["C86018"]

        # Confirm then mark id1 received so it is protected from deletion
        self.assertEqual(self.api.patch(self.base + "/procurement/" + id1, json={"status": "已确认采购"}).status_code, 200)
        self.assertEqual(self.api.patch(self.base + "/procurement/" + id1, json={"status": "已到货"}).status_code, 200)
        self.assertEqual(self.api.post(self.base + "/procurement/batch-delete", json={"ids": [id1]}).status_code, 409)
        self.assertEqual(self.api.post(self.base + "/procurement/batch-delete", json={"ids": ["missing-id"]}).status_code, 404)

        res_mixed = self.api.post(self.base + "/procurement/batch-delete", json={"ids": [id1, id2, id3, id2]})
        self.assertEqual(res_mixed.status_code, 200)
        body = res_mixed.json()
        self.assertEqual(set(body["deletedIds"]), {id2, id3})
        self.assertEqual(body["deletedCount"], 2)
        self.assertEqual(body["skippedReceivedCount"], 1)

        remaining_ids = {r["id"] for r in self.api.get(self.base + "/procurement").json()}
        self.assertIn(id1, remaining_ids)
        self.assertNotIn(id2, remaining_ids)
        self.assertNotIn(id3, remaining_ids)


if __name__ == "__main__":
    unittest.main()
