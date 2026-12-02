"""
End-to-end automated security & business-logic test suite for Phase 1:
- SQLite WAL + busy_timeout + synchronous + v6 30-table schema
- Two-layer profile isolation & bilateral friendship instant revocation / 24h cooldown / block
- Private board 404 isolation preserved when snapshotting to PCB Plaza
- Original & Curated PCB listings + SSRF-safe external URL validation
- 1-Click Publish to Stash Market (deduct_stock + non-catalog filtering)
- 7-step Pillow image security pipeline (413, 415 SVG, 422 bomb, 422 multi-frame, 400 corrupt, EXIF scrub)
- Notice-and-takedown abuse workflow
- personal_private deployment profile enforcement
"""

from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class TestPhase1SocialAndPlaza(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.db_path = Path(cls.tmp_dir.name) / "test_studio.db"
        cls.upload_dir = Path(cls.tmp_dir.name) / "uploads"
        os.environ["STUDIO_DB_PATH"] = str(cls.db_path)
        os.environ["STUDIO_UPLOAD_DIR"] = str(cls.upload_dir)
        os.environ["STUDIO_REGISTRATION_MODE"] = "open"
        os.environ["STUDIO_DEPLOYMENT_PROFILE"] = "community"
        os.environ["STUDIO_ANTI_BOT_MODE"] = "off"

        import app.db as db_mod
        import app.security as sec_mod
        db_mod.DB_PATH = cls.db_path
        sec_mod.UPLOAD_MEDIA_DIR = cls.upload_dir
        db_mod.init_db()

        import app.main as main_mod
        cls.main_mod = main_mod
        cls.db_mod = db_mod
        cls.client = TestClient(main_mod.app)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp_dir.cleanup()

    def _register(self, username: str, password: str = "pass1234", name: str = "") -> tuple[str, dict]:
        r = self.client.post(
            "/studio/api/auth/register",
            json={"username": username, "password": password, "name": name or username},
        )
        self.assertEqual(r.status_code, 200, r.text)
        data = r.json()
        return data["token"], data["member"]

    def test_01_schema_and_pragmas(self) -> None:
        with self.db_mod.get_conn() as conn:
            ver = conn.execute("PRAGMA user_version").fetchone()[0]
            jmode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            bto = conn.execute("PRAGMA busy_timeout").fetchone()[0]
            tables = [
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
                )
            ]
        self.assertEqual(ver, 9)
        self.assertEqual(jmode.lower(), "wal")
        self.assertEqual(bto, 5000)
        self.assertEqual(len(tables), 34)

    def test_02_two_layer_profiles_and_bilateral_friendships(self) -> None:
        tok_a, mem_a = self._register("alice_chef", name="Alice")
        tok_b, mem_b = self._register("bob_maker", name="Bob")
        ha = {"Authorization": f"Bearer {tok_a}"}
        hb = {"Authorization": f"Bearer {tok_b}"}

        # Alice updates public + private trade profile
        r = self.client.put(
            "/studio/api/social/public-profile",
            headers=ha,
            json={
                "bio": "STM32 power designer",
                "tags": ["STM32", "Power"],
                "socialLinks": [
                    {"label": "GitHub", "url": "https://github.com/alice-hw"},
                ],
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["socialLinks"][0]["platform"], "github")

        r = self.client.put(
            "/studio/api/social/trade-profile",
            headers=ha,
            json={
                "wechatOrIm": "wx_alice_secret",
                "tradePlatform": "第三方担保平台",
                "tradeHandle": "alice_store",
                "tradeUrl": "https://example.com/alice",
                "shippingRegion": "深圳",
                "tradeNotes": "24h ship",
                "visibilityMode": "friends_only",
            },
        )
        self.assertEqual(r.status_code, 200, r.text)

        # Verify GET /studio/api/members NEVER leaks Alice's private trade fields to Bob
        m_list = self.client.get("/studio/api/members", headers=hb).json()
        alice_in_list = next(x for x in m_list if x["id"] == mem_a["id"])
        self.assertEqual(alice_in_list["contactInfo"], "")
        self.assertEqual(alice_in_list["tradeHandle"], "")

        # Public profile returns zero trade info
        pub = self.client.get(f"/studio/api/social/users/{mem_a['id']}/public", headers=hb)
        self.assertEqual(pub.status_code, 200)
        pub_json = pub.json()
        self.assertNotIn("wechatOrIm", pub_json)
        self.assertFalse(pub_json["canViewTradeProfile"])

        # Gated /trade returns 403 before friendship
        tr_denied = self.client.get(f"/studio/api/social/users/{mem_a['id']}/trade", headers=hb)
        self.assertEqual(tr_denied.status_code, 403)

        # Bob sends friend request -> Alice accepts
        req = self.client.post(
            "/studio/api/social/friends/request",
            headers=hb,
            json={"targetMemberId": mem_a["id"], "note": "hi alice"},
        )
        self.assertEqual(req.status_code, 200)
        self.assertEqual(req.json()["status"], "pending")

        acc = self.client.post(
            f"/studio/api/social/friends/{mem_b['id']}/respond",
            headers=ha,
            json={"decision": "accept"},
        )
        self.assertEqual(acc.status_code, 200)
        self.assertEqual(acc.json()["status"], "accepted")

        # Now Bob CAN read Alice's gated trade profile
        tr_ok = self.client.get(f"/studio/api/social/users/{mem_a['id']}/trade", headers=hb)
        self.assertEqual(tr_ok.status_code, 200, tr_ok.text)
        self.assertEqual(tr_ok.json()["wechatOrIm"], "wx_alice_secret")

        # Alice unilaterally unfriends Bob -> IMMEDIATE 403 on next request
        rem = self.client.delete(f"/studio/api/social/friends/{mem_b['id']}", headers=ha)
        self.assertEqual(rem.status_code, 200)
        tr_revoked = self.client.get(f"/studio/api/social/users/{mem_a['id']}/trade", headers=hb)
        self.assertEqual(tr_revoked.status_code, 403)

        # Bob re-requesting within 24h cooldown -> 429
        cd = self.client.post(
            "/studio/api/social/friends/request",
            headers=hb,
            json={"targetMemberId": mem_a["id"], "note": "retry immediately"},
        )
        self.assertEqual(cd.status_code, 429)

        # Alice blocks Bob -> Bob gets 403
        blk = self.client.delete(f"/studio/api/social/friends/{mem_b['id']}?block=true", headers=ha)
        self.assertEqual(blk.status_code, 200)
        blk_req = self.client.post(
            "/studio/api/social/friends/request",
            headers=hb,
            json={"targetMemberId": mem_a["id"]},
        )
        self.assertEqual(blk_req.status_code, 403)
        unblk = self.client.post(f"/studio/api/social/friends/{mem_b['id']}/unblock", headers=ha)
        self.assertEqual(unblk.status_code, 200)

    def test_03_pillow_7_step_image_security(self) -> None:
        tok, _ = self._register("img_tester")
        hdr = {"Authorization": f"Bearer {tok}"}

        # 1. > 5 MiB -> HTTP 413
        big_bytes = b"\x00" * (5 * 1024 * 1024 + 512)
        r413 = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("big.jpg", big_bytes, "image/jpeg")},
        )
        self.assertEqual(r413.status_code, 413)

        # 2. SVG disguised as .jpg -> HTTP 415
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        r415 = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("evil.jpg", svg, "image/jpeg")},
        )
        self.assertEqual(r415.status_code, 415)

        # 3. Decompression bomb (6000x6000 = 36,000,000 px > 25,000,000) -> HTTP 422
        bomb_buf = io.BytesIO()
        Image.new("RGB", (6000, 6000), (0, 0, 0)).save(bomb_buf, format="PNG")
        r422_bomb = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("bomb.png", bomb_buf.getvalue(), "image/png")},
        )
        self.assertEqual(r422_bomb.status_code, 422)

        # 4. Multi-frame animated WEBP -> HTTP 422
        anim_buf = io.BytesIO()
        f1 = Image.new("RGB", (32, 32), (255, 0, 0))
        f2 = Image.new("RGB", (32, 32), (0, 255, 0))
        f1.save(anim_buf, format="WEBP", save_all=True, append_images=[f2], duration=100, loop=0)
        r422_anim = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("anim.webp", anim_buf.getvalue(), "image/webp")},
        )
        self.assertEqual(r422_anim.status_code, 422)

        # 5. Corrupt truncated PNG -> HTTP 400
        good_png = io.BytesIO()
        Image.new("RGB", (128, 128), (10, 20, 30)).save(good_png, format="PNG")
        truncated = good_png.getvalue()[:48]
        r400 = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("broken.png", truncated, "image/png")},
        )
        self.assertIn(r400.status_code, (400, 415))

        # 6 & 7. Valid JPEG with EXIF secret -> 200, random UUID, EXIF stripped, nosniff header
        exif = Image.Exif()
        exif[0x010E] = "SECRET_HOME_GPS_LOCATION"
        jpg_buf = io.BytesIO()
        Image.new("RGB", (64, 64), (100, 120, 140)).save(jpg_buf, format="JPEG", exif=exif)
        self.assertIn(b"SECRET_HOME_GPS_LOCATION", jpg_buf.getvalue())

        r200 = self.client.post(
            "/studio/api/pcb-market/cover-image",
            headers=hdr,
            files={"file": ("../../etc/passwd.jpg", jpg_buf.getvalue(), "image/jpeg")},
        )
        self.assertEqual(r200.status_code, 200, r200.text)
        img_id = r200.json()["imageId"]
        self.assertRegex(img_id, r"^[a-f0-9]{32}\.jpg$")
        fetched = self.client.get(f"/studio/api/media/{img_id}")
        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(fetched.headers.get("x-content-type-options"), "nosniff")
        self.assertNotIn(b"SECRET_HOME_GPS_LOCATION", fetched.content)

    def test_04_pcb_plaza_snapshot_isolation_ssrf_and_1click_demand(self) -> None:
        tok_a, _ = self._register("pcb_owner")
        tok_b, _ = self._register("pcb_buyer")
        ha = {"Authorization": f"Bearer {tok_a}"}
        hb = {"Authorization": f"Bearer {tok_b}"}

        # Seed a known LCSC code in supplier_parts so test runs even without mounted 1.5GB catalog
        with self.db_mod.get_conn() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO supplier_parts
                    (lcsc_code, model, details_json, quote_json, observed_at)
                VALUES ('C25804', '0603WAF1002T5E', '{"model":"0603 10k","package":"0603","description":"10k Resistor"}', '{}', 0)
                """
            )
            conn.execute(
                """
                INSERT OR REPLACE INTO supplier_parts
                    (lcsc_code, model, details_json, quote_json, observed_at)
                VALUES ('C14663', 'CL10B104KB8NNNC', '{"model":"0603 100nF","package":"0603","description":"100nF Cap"}', '{}', 0)
                """
            )
            conn.commit()

        # Owner creates private board + saves BOM
        brd = self.client.post(
            "/studio/api/boards",
            headers=ha,
            json={
                "name": "ESP32-S3 Servo Board",
                "revision": "v1.2",
                "mcu": "ESP32-S3",
                "layers": 4,
                "dimensions": "50x40mm",
                "status": "可用",
                "notes": "private notes",
            },
        )
        self.assertEqual(brd.status_code, 200, brd.text)
        board_id = brd.json()["id"]
        self.client.put(
            f"/studio/api/boards/{board_id}/bom",
            headers=ha,
            json={
                "baseVersionId": None,
                "label": "v1.2",
                "lines": [
                    {"designator": "R1,R2", "lcscCode": "C25804", "name": "10k 0603", "footprint": "0603", "qtyPerBoard": 2},
                    {"designator": "C1", "lcscCode": "C14663", "name": "100nF 0603", "footprint": "0603", "qtyPerBoard": 5},
                ],
            },
        )

        # Cross-account isolation: Buyer CANNOT snapshot Owner's private board -> 404
        steal = self.client.post(
            "/studio/api/pcb-market/listings",
            headers=hb,
            json={"sourceType": "original", "sourceBoardId": board_id, "title": "Stolen Board"},
        )
        self.assertEqual(steal.status_code, 404)

        # Curated listing MUST provide originalAuthorName + https originalSourceUrl
        bad_cur = self.client.post(
            "/studio/api/pcb-market/listings",
            headers=hb,
            json={
                "sourceType": "curated",
                "title": "Missing attribution",
                "bomItems": [{"lcscCode": "C25804", "partName": "10k", "qtyPerBoard": 1}],
            },
        )
        self.assertEqual(bad_cur.status_code, 400)

        # SSRF URL checks: reject metadata IP, http://, and @ userinfo
        for bad_url in (
            "http://example.com/a",
            "https://169.254.169.254/latest/meta-data/",
            "https://evil@github.com/repo",
            "https://localhost/secret",
        ):
            bad_link = self.client.post(
                "/studio/api/pcb-market/listings",
                headers=ha,
                json={
                    "sourceType": "original",
                    "title": "SSRF Test",
                    "bomItems": [{"lcscCode": "C25804", "partName": "10k", "qtyPerBoard": 1}],
                    "links": [{"label": "bad", "url": bad_url}],
                },
            )
            self.assertEqual(bad_link.status_code, 400, f"Should reject {bad_url}")

        # Owner publishes valid original snapshot + 1 non-catalog custom part
        pub = self.client.post(
            "/studio/api/pcb-market/listings",
            headers=ha,
            json={
                "sourceType": "original",
                "sourceBoardId": board_id,
                "title": "ESP32-S3 Servo Board",
                "summary": "电容稳压驱动板",
                "licenseSpdx": "CERN-OHL-P-2.0",
                "bomItems": [
                    {"lcscCode": "C25804", "partName": "10k 电阻", "specFootprint": "0603", "qtyPerBoard": 2},
                    {"lcscCode": "C14663", "partName": "100nF 电容", "specFootprint": "0603", "qtyPerBoard": 5},
                    {"lcscCode": "", "partName": "定制 CNC 铝壳", "specFootprint": "Custom", "qtyPerBoard": 1},
                ],
                "links": [{"label": "Bilibili Demo", "url": "https://www.bilibili.com/video/BV1xx411c7mD"}],
            },
        )
        self.assertEqual(pub.status_code, 200, pub.text)
        listing = pub.json()
        self.assertEqual(listing["catalogMatchedLines"], 2)
        self.assertEqual(listing["nonCatalogLines"], 1)
        self.assertEqual(listing["links"][0]["platform"], "bilibili")

        # Deleting private board NEVER deletes published PCB listing snapshot
        del_b = self.client.delete(f"/studio/api/boards/{board_id}", headers=ha)
        self.assertEqual(del_b.status_code, 200)
        still_there = self.client.get(f"/studio/api/pcb-market/listings/{listing['id']}", headers=hb)
        self.assertEqual(still_there.status_code, 200)

        # Search handles hyphenated ESP32-S3 AND 2-char Chinese "电容"
        s1 = self.client.get("/studio/api/pcb-market/listings?q=ESP32-S3", headers=hb).json()
        s2 = self.client.get("/studio/api/pcb-market/listings?q=电容", headers=hb).json()
        self.assertGreaterEqual(s1["total"], 1)
        self.assertGreaterEqual(s2["total"], 1)

        # Buyer already has 10x C25804 in stash -> preview deduct_stock for 2 sets:
        # needs 4x C25804 (covered!), 10x C14663 (shortage=10!), 2x CNC case (non-catalog skipped!)
        self.client.post(
            "/studio/api/bom/item",
            headers=hb,
            json={
                "lcscCode": "C25804",
                "mpn": "0603-10K",
                "name": "10k 电阻",
                "category": "电阻",
                "footprintName": "0603",
                "quantity": 10,
                "safeMin": 2,
                "location": "A1",
            },
        )
        prev = self.client.post(
            f"/studio/api/pcb-market/listings/{listing['id']}/preview-demand",
            headers=hb,
            json={"boardSets": 2, "mode": "deduct_stock"},
        )
        self.assertEqual(prev.status_code, 200, prev.text)
        pj = prev.json()
        self.assertEqual(pj["summary"]["readyCount"], 1)
        self.assertEqual(pj["summary"]["coveredCount"], 1)
        self.assertEqual(pj["summary"]["nonCatalogCount"], 1)
        self.assertEqual(pj["readyToPublish"][0]["lcscCode"], "C14663")
        self.assertEqual(pj["readyToPublish"][0]["shortageQty"], 10)

        # 1-Click Publish to Stash Market
        pushed = self.client.post(
            f"/studio/api/pcb-market/listings/{listing['id']}/publish-demand",
            headers=hb,
            json={"boardSets": 2, "mode": "deduct_stock"},
        )
        self.assertEqual(pushed.status_code, 200, pushed.text)
        self.assertEqual(pushed.json()["publishedCount"], 1)
        self.assertEqual(pushed.json()["skippedNonCatalogCount"], 1)

        # Notice-and-takedown workflow: report -> admin takedown -> listing returns 404 to public
        rpt = self.client.post(
            f"/studio/api/pcb-market/listings/{listing['id']}/report",
            headers=hb,
            json={"reporterIdentity": "Rights Holder <ip@example.com>", "evidenceText": "Unauthorized upload proof URL https://example.com"},
        )
        self.assertEqual(rpt.status_code, 200)
        rid = rpt.json()["reportId"]

        # First registered user (alice_chef) is admin -> takedown
        # Look up admin token via login
        adm_login = self.client.post("/studio/api/auth/login", json={"username": "alice_chef", "password": "pass1234"})
        hadm = {"Authorization": f"Bearer {adm_login.json()['token']}"}
        td = self.client.patch(
            f"/studio/api/pcb-market/reports/{rid}",
            headers=hadm,
            json={"takedownStatus": "takedown", "adminNote": "Verified notice"},
        )
        self.assertEqual(td.status_code, 200)
        gone = self.client.get(f"/studio/api/pcb-market/listings/{listing['id']}", headers=hb)
        self.assertEqual(gone.status_code, 404)

    def test_05_personal_private_deployment_profile(self) -> None:
        os.environ["STUDIO_DEPLOYMENT_PROFILE"] = "personal_private"
        try:
            r1 = self.client.get("/studio/api/public/pcbs")
            r2 = self.client.get("/studio/api/pcb-market/listings")
            r3 = self.client.get("/.well-known/cookstash-node.json")
            self.assertEqual(r1.status_code, 403)
            self.assertEqual(r2.status_code, 403)
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(r3.json()["deploymentProfile"], "personal_private")
            self.assertEqual(r3.json()["endpoints"], {})
        finally:
            os.environ["STUDIO_DEPLOYMENT_PROFILE"] = "community"

    def test_06_parse_pcb_bom_upload(self) -> None:
        import io
        import openpyxl

        login = self.client.post("/studio/api/auth/login", json={"username": "alice_chef", "password": "pass1234"})
        ha = {"Authorization": f"Bearer {login.json()['token']}"}

        # 1. UTF-8 CSV with BOM preamble + catalog & non-catalog custom part
        csv_text = (
            "PCB BOM Export\n"
            "嘉立创编号,器件名称,封装,位号,单板用量,备注\n"
            "C25804,10k 电阻,0603,\"R1,R2\",2,\n"
            ",定制 CNC 外壳,CNC,-,1,手工采购\n"
        )
        r_csv = self.client.post(
            "/studio/api/pcb-market/parse-bom",
            headers=ha,
            files={"file": ("demo-board.csv", csv_text.encode("utf-8-sig"), "text/csv")},
        )
        self.assertEqual(r_csv.status_code, 200, r_csv.text)
        j_csv = r_csv.json()
        self.assertEqual(j_csv["totalLines"], 2)
        self.assertEqual(j_csv["catalogMatchedCount"], 1)
        self.assertEqual(j_csv["items"][0]["lcscCode"], "C25804")
        self.assertEqual(j_csv["items"][0]["qtyPerBoard"], 2)
        self.assertEqual(j_csv["items"][1]["lcscCode"], "")
        self.assertEqual(j_csv["items"][1]["partName"], "定制 CNC 外壳")

        # 2. GB18030 CSV (typical EasyEDA Windows export)
        gbk_csv = "商品编号,名称,封装,位号,数量\nC14663,100nF 贴片电容,0603,C1 C2 C3,3\n".encode("gb18030")
        r_gbk = self.client.post(
            "/studio/api/pcb-market/parse-bom",
            headers=ha,
            files={"file": ("lceda_gbk.csv", gbk_csv, "text/csv")},
        )
        self.assertEqual(r_gbk.status_code, 200, r_gbk.text)
        self.assertEqual(r_gbk.json()["items"][0]["lcscCode"], "C14663")
        self.assertEqual(r_gbk.json()["items"][0]["qtyPerBoard"], 3)

        # 3. Excel .xlsx upload
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["LCSC Part", "Comment", "Footprint", "Designator", "Quantity"])
        ws.append(["C25804", "10k", "0603", "R1,R2,R3,R4", 4])
        buf = io.BytesIO()
        wb.save(buf)
        r_xlsx = self.client.post(
            "/studio/api/pcb-market/parse-bom",
            headers=ha,
            files={
                "file": (
                    "board.xlsx",
                    buf.getvalue(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
        self.assertEqual(r_xlsx.status_code, 200, r_xlsx.text)
        self.assertEqual(r_xlsx.json()["totalLines"], 1)
        self.assertEqual(r_xlsx.json()["items"][0]["qtyPerBoard"], 4)

    def test_07_friend_stash_access_and_cancel_outgoing_request(self) -> None:
        # Register two non-admin users to test strict friend-gated BOM viewing
        ta, mem_a = self._register("maker_u1", name="Maker U1")
        tb, mem_b = self._register("maker_u2", name="Maker U2")
        uid_a, uid_b = mem_a["id"], mem_b["id"]
        ha = {"Authorization": f"Bearer {ta}"}
        hb = {"Authorization": f"Bearer {tb}"}

        # Add a part to Maker U2's stash
        add = self.client.post(
            "/studio/api/bom/item",
            headers=hb,
            json={
                "lcscCode": "C25804",
                "mpn": "0603WAF1002T5E",
                "name": "10k 0603",
                "footprintName": "0603",
                "quantity": 42,
                "safeMin": 5,
            },
        )
        self.assertEqual(add.status_code, 200, add.text)

        # Before friendship: U1 cannot inspect U2's BOM
        denied = self.client.get(f"/studio/api/bom?owner_id={uid_b}", headers=ha)
        self.assertEqual(denied.status_code, 403)

        # U1 sends request, then withdraws it cleanly (no 24h cooldown)
        req1 = self.client.post(
            "/studio/api/social/friends/request",
            headers=ha,
            json={"targetMemberId": uid_b, "note": "hi"},
        )
        self.assertEqual(req1.status_code, 200)
        cancel = self.client.delete(f"/studio/api/social/friends/{uid_b}", headers=ha)
        self.assertEqual(cancel.status_code, 200, cancel.text)
        self.assertTrue(cancel.json().get("cancelled"))

        # Re-request succeeds immediately without cooldown, then U2 accepts
        req2 = self.client.post(
            "/studio/api/social/friends/request",
            headers=ha,
            json={"targetMemberId": uid_b, "note": "hi again"},
        )
        self.assertEqual(req2.status_code, 200, req2.text)
        acc = self.client.post(
            f"/studio/api/social/friends/{uid_a}/respond",
            headers=hb,
            json={"decision": "accept"},
        )
        self.assertEqual(acc.status_code, 200)

        # Now U1 sees U2's stashPartCount == 1 in /friends and can read U2's BOM & owner_id=all
        fr = self.client.get("/studio/api/social/friends", headers=ha).json()
        self.assertEqual(len(fr["friends"]), 1)
        self.assertEqual(fr["friends"][0]["profile"]["stats"]["stashPartCount"], 1)

        allowed = self.client.get(f"/studio/api/bom?owner_id={uid_b}", headers=ha)
        self.assertEqual(allowed.status_code, 200, allowed.text)
        self.assertEqual(len(allowed.json()), 1)
        self.assertEqual(allowed.json()[0]["lcscCode"], "C25804")

        all_bom = self.client.get("/studio/api/bom?owner_id=all", headers=ha)
        self.assertEqual(all_bom.status_code, 200)
        self.assertTrue(any(x["ownerId"] == uid_b for x in all_bom.json()))


if __name__ == "__main__":
    unittest.main()
