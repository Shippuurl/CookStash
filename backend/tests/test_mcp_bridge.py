"""
End-to-end automated test suite for CookStash Built-in MCP Server & AI Bridge Detection:
- Personal MCP API key generation, rotation, Bearer auth, and immediate revocation
- Streamable HTTP JSON-RPC 2.0 (initialize, ping, tools/list >= 28 tools, tools/call)
- AI bridge detection (unbridged -> UI probe stays unbridged -> external AI client flips connected=True -> disconnect/revoke resets)
- Full-stack tool dispatch across inventory, boards, kit check, multi-board plan, procurement, market, plaza, footprints, admin invites, backup
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class TestMcpBridge(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.db_path = Path(cls.tmp_dir.name) / "test_mcp.db"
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
        cls.client = TestClient(main_mod.app)

        r = cls.client.post(
            "/studio/api/auth/register",
            json={"username": "mcp_admin", "password": "pass1234", "name": "MCP Admin"},
        )
        assert r.status_code == 200, r.text
        data = r.json()
        cls.session_token = data["token"]
        cls.auth_hdr = {"Authorization": f"Bearer {cls.session_token}"}

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp_dir.cleanup()

    def _rpc(self, method: str, params: dict | None = None, headers: dict | None = None) -> dict:
        r = self.client.post(
            "/studio/api/mcp",
            headers=headers or self.auth_hdr,
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_01_key_lifecycle_and_bridge_state(self) -> None:
        # Initially unbridged and no API key
        s0 = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertFalse(s0["connected"])
        self.assertFalse(s0["hasApiKey"])
        self.assertGreaterEqual(s0["toolCount"], 28)

        # In-browser UI probe must NOT falsely flip connected to True
        probe_hdr = {**self.auth_hdr, "X-CookStash-Ui-Probe": "1"}
        res_probe = self._rpc("tools/list", headers=probe_hdr)
        self.assertGreaterEqual(len(res_probe["result"]["tools"]), 28)
        s_after_probe = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertFalse(s_after_probe["connected"])

        # Generate personal MCP API key
        k = self.client.post("/studio/api/mcp/key", headers=self.auth_hdr, json={"label": "Claude"}).json()
        self.assertTrue(k["ok"])
        self.assertTrue(k["apiKey"].startswith("csk_"))
        key_hdr = {"Authorization": f"Bearer {k['apiKey']}"}

        # External AI initializes via personal API key -> immediately marks connected=True
        init_res = self._rpc(
            "initialize",
            params={"protocolVersion": "2024-11-05", "clientInfo": {"name": "Claude Code", "version": "1.2.0"}},
            headers=key_hdr,
        )
        self.assertEqual(init_res["result"]["serverInfo"]["name"], "cookstash")

        s_conn = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertTrue(s_conn["connected"])
        self.assertTrue(s_conn["hasApiKey"])
        self.assertEqual(s_conn["activeClients"][0]["clientName"], "Claude Code")

        # Disconnect resets connected flag while keeping key valid
        self.client.post("/studio/api/mcp/disconnect", headers=self.auth_hdr)
        s_disc = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertFalse(s_disc["connected"])
        self.assertTrue(s_disc["hasApiKey"])

        # Revoking key rejects subsequent MCP calls with 401
        self.client.delete("/studio/api/mcp/key", headers=self.auth_hdr)
        r_revoked = self.client.post(
            "/studio/api/mcp",
            headers=key_hdr,
            json={"jsonrpc": "2.0", "id": 9, "method": "ping"},
        )
        self.assertEqual(r_revoked.status_code, 401)

    def test_02_full_stack_tool_dispatch(self) -> None:
        # First verify read_only scope blocks mutating tools (Parasuraman LOA safety)
        k_ro = self.client.post(
            "/studio/api/mcp/key", headers=self.auth_hdr, json={"label": "RO-Client", "scope": "read_only"}
        ).json()
        self.assertEqual(k_ro["scope"], "read_only")
        ro_hdr = {"Authorization": f"Bearer {k_ro['apiKey']}", "X-CookStash-MCP-Client": "RO-Client"}
        # Read-only tool succeeds
        ro_ok = self._rpc("tools/call", {"name": "bom_health", "arguments": {}}, headers=ro_hdr)["result"]
        self.assertFalse(ro_ok.get("isError"))
        # Mutating tool blocked cleanly
        ro_blocked = self._rpc(
            "tools/call",
            {"name": "bom_add_item", "arguments": {"lcsc_code": "C14663", "name": "Test"}},
            headers=ro_hdr,
        )["result"]
        self.assertTrue(ro_blocked.get("isError"))
        self.assertIn("read_only", ro_blocked["content"][0]["text"])

        # Rotate to read_write scope for full write tests
        k = self.client.post(
            "/studio/api/mcp/key", headers=self.auth_hdr, json={"label": "Cursor", "scope": "read_write"}
        ).json()
        self.assertEqual(k["scope"], "read_write")
        key_hdr = {"Authorization": f"Bearer {k['apiKey']}", "X-CookStash-MCP-Client": "Cursor"}

        # Verify annotations (readOnlyHint / destructiveHint) & Chinese descriptions
        listed = self._rpc("tools/list", headers=key_hdr)["result"]["tools"]
        del_tool = next(t for t in listed if t["name"] == "bom_delete_board")
        self.assertTrue(del_tool["annotations"]["destructiveHint"])
        self.assertFalse(del_tool["annotations"]["readOnlyHint"])
        st_meta = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertTrue(all(t.get("descriptionZh") for t in st_meta["tools"]))
        self.assertGreaterEqual(len(st_meta.get("recentAuditLogs") or []), 2)

        def call_tool(name: str, arguments: dict | None = None) -> dict:
            resp = self._rpc("tools/call", {"name": name, "arguments": arguments or {}}, headers=key_hdr)
            res = resp["result"]
            self.assertFalse(res.get("isError"), f"{name} failed: {res}")
            return json.loads(res["content"][0]["text"])

        # 1. Health + add part + list + adjust stock
        h = call_tool("bom_health")
        self.assertTrue(h["ok"])

        added = call_tool(
            "bom_add_item",
            {"lcsc_code": "C14663", "name": "100nF 50V 0402", "footprint_name": "0402", "quantity": 50},
        )
        self.assertEqual(added["lcscCode"], "C14663")

        inv = call_tool("bom_list_inventory", {"query": "C14663"})
        self.assertEqual(inv["total"], 1)

        adj = call_tool("bom_adjust_stock", {"item_id": added["id"], "reason": "盘点", "quantity": 40, "note": "AI 盘点"})
        self.assertEqual(adj["quantity"], 40)

        # 2. Create board + write structured BOM + check build + multi-board plan
        brd = call_tool("bom_create_board", {"name": "MCP Test FOC", "mcu": "STM32G431", "layers": 4})
        bid = brd["id"]
        saved = call_tool(
            "bom_save_board_bom",
            {
                "board_id": bid,
                "label": "AI-V1",
                "lines": [
                    {"lcscCode": "C14663", "name": "100nF", "footprint": "0402", "designator": "C1-C10", "qtyPerBoard": 10},
                    {"lcscCode": "C999999", "name": "DRV8301", "footprint": "TSSOP-56", "designator": "U1", "qtyPerBoard": 1},
                ],
            },
        )
        self.assertTrue(saved["ok"])

        chk = call_tool("bom_check_build", {"board_id": bid, "planned_qty": 2})
        self.assertEqual(chk["okCount"], 1)
        self.assertEqual(chk["shortageCount"], 1)
        self.assertEqual(chk["shortages"][0]["lcscCode"], "C999999")

        plan = call_tool("bom_plan_multi_boards", {"boards": {bid: 3}})
        self.assertEqual(plan["totalUniqueParts"], 2)

        # 3. Export shortage -> procurement list -> update -> backup -> admin invites -> plaza/federation
        exp = call_tool("bom_export_shortage", {"board_id": bid, "planned_qty": 2})
        self.assertTrue(exp["ok"])

        proc = call_tool("bom_list_procurement")
        self.assertGreaterEqual(proc["total"], 1)

        fps = call_tool("footprints_list")
        self.assertIn("footprints", fps)

        plaza = call_tool("plaza_list_pcbs")
        self.assertIn("items", plaza)

        peers = call_tool("federation_list_peers")
        self.assertIsInstance(peers, list)

        inv_created = call_tool("admin_manage_invites", {"action": "create", "note": "mcp-test", "max_uses": 3, "expires_days": 0})
        code = inv_created["invites"][0]["code"]
        self.assertEqual(inv_created["invites"][0]["maxUses"], 3)
        call_tool("admin_manage_invites", {"action": "revoke", "code": code})
        call_tool("admin_manage_invites", {"action": "delete", "code": code})

        bak = call_tool("backup_export_summary")
        self.assertGreaterEqual(bak["bomCount"], 1)
        self.assertGreaterEqual(bak["boardCount"], 1)

        # Verify connection counter recorded calls
        status = self.client.get("/studio/api/mcp/status", headers=self.auth_hdr).json()
        self.assertTrue(status["connected"])
        self.assertGreaterEqual(status["totalCalls"], 10)
        self.assertEqual(status["activeClients"][0]["clientName"], "Cursor")


if __name__ == "__main__":
    unittest.main()
