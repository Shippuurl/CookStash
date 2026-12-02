import hashlib
import hmac
import os
import secrets
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path

DB_PATH = Path(os.environ.get("STUDIO_DB_PATH", "/app/data/studio.db"))


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000
    ).hex()
    return f"{salt}${dk}"


def verify_password(password: str, stored: str) -> bool:
    if "$" not in stored:
        return False
    salt, expected = stored.split("$", 1)
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000
    ).hex()
    return hmac.compare_digest(dk, expected)


def get_conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def resolve_member_row_by_token(conn: sqlite3.Connection, token: str):
    """Resolve an active member row from either a web session token or a personal MCP API key (csk_...)."""
    if not token:
        return None
    row = conn.execute(
        """
        SELECT m.* FROM sessions s
        JOIN members m ON m.id = s.member_id
        WHERE s.token = ?
        """,
        (token,),
    ).fetchone()
    if row:
        return row
    if token.startswith("csk_"):
        key_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        krow = conn.execute(
            """
            SELECT k.id AS key_id, k.scope AS key_scope, m.* FROM mcp_api_keys k
            JOIN members m ON m.id = k.member_id
            WHERE k.key_hash = ? AND k.revoked = 0
            """,
            (key_hash,),
        ).fetchone()
        if krow:
            now_ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            try:
                conn.execute(
                    "UPDATE mcp_api_keys SET last_used_at = ? WHERE id = ?",
                    (now_ts, krow["key_id"]),
                )
                conn.commit()
            except sqlite3.Error:
                pass
            return krow
    return None


def _auto_hot_backup(conn: sqlite3.Connection, from_version: int, to_version: int) -> None:
    """Create a consistent SQLite VACUUM INTO snapshot before major schema upgrades."""
    if from_version <= 0 or from_version >= to_version or not DB_PATH.exists():
        return
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = DB_PATH.parent / f"studio-pre-v{to_version}-{ts}.sqlite3"
    if backup_path.exists():
        return
    try:
        escaped = str(backup_path).replace("'", "''")
        conn.execute(f"VACUUM INTO '{escaped}'")
    except sqlite3.Error:
        # Never block startup if backup disk is read-only or temp DB is in-memory
        pass


def init_db() -> None:
    with get_conn() as conn:
        cur_ver = conn.execute("PRAGMA user_version").fetchone()[0]
        if 0 < cur_ver < 6:
            _auto_hot_backup(conn, cur_ver, 6)

        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                initials TEXT NOT NULL,
                department TEXT NOT NULL,
                password_hash TEXT NOT NULL DEFAULT '',
                is_admin INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS bom_items (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                owner_name TEXT NOT NULL,
                lcsc_code TEXT NOT NULL,
                mpn TEXT NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                footprint_name TEXT NOT NULL,
                quantity INTEGER NOT NULL DEFAULT 0,
                safe_min INTEGER NOT NULL DEFAULT 5,
                location TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                jlc_stock INTEGER NOT NULL DEFAULT 0,
                unit_price REAL NOT NULL DEFAULT 0,
                currency TEXT NOT NULL DEFAULT 'USD',
                price_tiers_json TEXT NOT NULL DEFAULT '[]',
                moq INTEGER NOT NULL DEFAULT 1,
                min_increment INTEGER NOT NULL DEFAULT 1,
                jlc_updated_at TEXT NOT NULL DEFAULT '待后端同步',
                sync_status TEXT NOT NULL DEFAULT 'pending'
            );

            CREATE TABLE IF NOT EXISTS stock_adjustments (
                id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL REFERENCES bom_items(id),
                operator_id TEXT NOT NULL,
                reason TEXT NOT NULL,
                before_qty INTEGER NOT NULL,
                after_qty INTEGER NOT NULL CHECK(after_qty >= 0),
                note TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_stock_adjustments_item ON stock_adjustments(item_id);

            CREATE TABLE IF NOT EXISTS upload_batches (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                owner_name TEXT NOT NULL,
                file_name TEXT NOT NULL,
                board_name TEXT NOT NULL,
                item_count INTEGER NOT NULL,
                matched_count INTEGER NOT NULL,
                uploaded_at TEXT NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS footprints (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                pin_count INTEGER NOT NULL,
                dimensions TEXT NOT NULL,
                pitch TEXT NOT NULL,
                eda_library TEXT NOT NULL,
                has_3d_model INTEGER NOT NULL DEFAULT 1,
                linked_parts_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS boards (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                revision TEXT NOT NULL,
                product_model TEXT NOT NULL DEFAULT '未归类型号',
                mcu TEXT NOT NULL,
                layers INTEGER NOT NULL,
                dimensions TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                owner_name TEXT NOT NULL,
                bom_version TEXT NOT NULL,
                total_lines INTEGER NOT NULL,
                total_cost_per_board REAL NOT NULL,
                status TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                notes TEXT NOT NULL,
                bom_preview_json TEXT NOT NULL DEFAULT '[]'
            );

            CREATE TABLE IF NOT EXISTS board_builds (
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL,
                board_name TEXT NOT NULL,
                qty INTEGER NOT NULL,
                operator_id TEXT NOT NULL,
                operator_name TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                deducted_summary TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS purchase_requests (
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL,
                board_name TEXT NOT NULL,
                planned_qty INTEGER NOT NULL DEFAULT 1,
                lcsc_code TEXT NOT NULL,
                name TEXT NOT NULL,
                footprint TEXT NOT NULL DEFAULT '-',
                qty_per_board INTEGER NOT NULL DEFAULT 1,
                current_stock INTEGER NOT NULL DEFAULT 0,
                shortage_qty INTEGER NOT NULL DEFAULT 0,
                order_qty INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT '待确认',
                operator_id TEXT NOT NULL,
                operator_name TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS board_bom_versions (
                id INTEGER PRIMARY KEY,
                board_id TEXT NOT NULL REFERENCES boards(id),
                label TEXT NOT NULL,
                lines_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bom_versions_board ON board_bom_versions(board_id, id);

            CREATE TABLE IF NOT EXISTS stock_receipts (
                batch_ref TEXT NOT NULL,
                lcsc_code TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK(quantity > 0),
                purchase_id TEXT REFERENCES purchase_requests(id),
                operator_id TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY(batch_ref, lcsc_code)
            );
            CREATE TABLE IF NOT EXISTS receipt_stock_lines (
                batch_ref TEXT NOT NULL,
                lcsc_code TEXT NOT NULL,
                stock_id TEXT NOT NULL REFERENCES bom_items(id),
                location TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK(quantity > 0),
                FOREIGN KEY(batch_ref, lcsc_code) REFERENCES stock_receipts(batch_ref, lcsc_code)
            );
            CREATE TABLE IF NOT EXISTS receipt_imports (
                batch_ref TEXT PRIMARY KEY,
                quantities_json TEXT NOT NULL,
                upload_id TEXT NOT NULL REFERENCES upload_batches(id)
            );

            CREATE TABLE IF NOT EXISTS supplier_parts (
                lcsc_code TEXT PRIMARY KEY,
                model TEXT NOT NULL COLLATE NOCASE,
                details_json TEXT NOT NULL,
                quote_json TEXT NOT NULL,
                observed_at REAL NOT NULL,
                domestic_json TEXT,
                domestic_checked_at REAL
            );
            CREATE INDEX IF NOT EXISTS idx_supplier_parts_model ON supplier_parts(model);

            CREATE TABLE IF NOT EXISTS price_history (
                id TEXT PRIMARY KEY,
                lcsc_code TEXT NOT NULL,
                mpn TEXT NOT NULL DEFAULT '',
                unit_price REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'CNY',
                jlc_stock INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'baseline',
                recorded_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_price_history_code
                ON price_history(lcsc_code, recorded_at);

            CREATE TABLE IF NOT EXISTS vault_invites (
                token TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                label TEXT NOT NULL DEFAULT '默认分享链接',
                hide_price INTEGER NOT NULL DEFAULT 1,
                max_uses INTEGER NOT NULL DEFAULT 0,
                used_count INTEGER NOT NULL DEFAULT 0,
                revoked INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_vault_invites_owner ON vault_invites(owner_id);

            CREATE TABLE IF NOT EXISTS vault_memberships (
                id TEXT PRIMARY KEY,
                vault_owner_id TEXT NOT NULL,
                guest_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                apply_note TEXT NOT NULL DEFAULT '',
                can_view_price INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(vault_owner_id, guest_id)
            );
            CREATE INDEX IF NOT EXISTS idx_vault_memberships_owner ON vault_memberships(vault_owner_id);
            CREATE INDEX IF NOT EXISTS idx_vault_memberships_guest ON vault_memberships(guest_id);

            CREATE TABLE IF NOT EXISTS material_requests (
                id TEXT PRIMARY KEY,
                vault_owner_id TEXT NOT NULL,
                requester_id TEXT NOT NULL,
                requester_name TEXT NOT NULL,
                owner_name TEXT NOT NULL,
                board_name TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                owner_reply TEXT NOT NULL DEFAULT '',
                transfer_to_requester INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mat_req_owner ON material_requests(vault_owner_id, status);
            CREATE INDEX IF NOT EXISTS idx_mat_req_requester ON material_requests(requester_id, status);

            CREATE TABLE IF NOT EXISTS material_request_items (
                id TEXT PRIMARY KEY,
                request_id TEXT NOT NULL REFERENCES material_requests(id) ON DELETE CASCADE,
                bom_item_id TEXT NOT NULL,
                lcsc_code TEXT NOT NULL,
                mpn TEXT NOT NULL,
                name TEXT NOT NULL,
                footprint_name TEXT NOT NULL,
                requested_qty INTEGER NOT NULL,
                approved_qty INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_mat_req_items_req ON material_request_items(request_id);

            CREATE TABLE IF NOT EXISTS market_demands (
                id TEXT PRIMARY KEY,
                requester_id TEXT NOT NULL,
                requester_name TEXT NOT NULL,
                title TEXT NOT NULL,
                trade_platform TEXT NOT NULL DEFAULT '第三方平台',
                note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'open',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_market_demands_status ON market_demands(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_market_demands_req ON market_demands(requester_id);

            CREATE TABLE IF NOT EXISTS market_demand_items (
                id TEXT PRIMARY KEY,
                demand_id TEXT NOT NULL REFERENCES market_demands(id) ON DELETE CASCADE,
                lcsc_code TEXT NOT NULL,
                mpn TEXT NOT NULL,
                name TEXT NOT NULL,
                footprint_name TEXT NOT NULL,
                need_qty INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_market_demand_items_demand ON market_demand_items(demand_id);

            CREATE TABLE IF NOT EXISTS market_offers (
                id TEXT PRIMARY KEY,
                demand_id TEXT NOT NULL REFERENCES market_demands(id) ON DELETE CASCADE,
                chef_id TEXT NOT NULL,
                chef_name TEXT NOT NULL,
                matched_count INTEGER NOT NULL DEFAULT 0,
                total_items INTEGER NOT NULL DEFAULT 0,
                match_rate REAL NOT NULL DEFAULT 0,
                supplied_items_json TEXT NOT NULL DEFAULT '[]',
                quoted_price_cny REAL,
                trade_platform TEXT NOT NULL DEFAULT '第三方平台',
                trade_handle TEXT NOT NULL DEFAULT '',
                trade_link TEXT NOT NULL DEFAULT '',
                message TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'offered',
                material_request_id TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(demand_id, chef_id)
            );
            CREATE INDEX IF NOT EXISTS idx_market_offers_demand ON market_offers(demand_id);
            CREATE INDEX IF NOT EXISTS idx_market_offers_chef ON market_offers(chef_id);

            -- v6: Two-layer profiles (physical isolation between public social & private trade info)
            CREATE TABLE IF NOT EXISTS member_public_profiles (
                member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
                bio TEXT NOT NULL DEFAULT '',
                tags_json TEXT NOT NULL DEFAULT '[]',
                social_links_json TEXT NOT NULL DEFAULT '[]',
                avatar_image_id TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS member_trade_profiles (
                member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
                wechat_or_im TEXT NOT NULL DEFAULT '',
                trade_platform TEXT NOT NULL DEFAULT '第三方平台',
                trade_handle TEXT NOT NULL DEFAULT '',
                trade_url TEXT NOT NULL DEFAULT '',
                shipping_region TEXT NOT NULL DEFAULT '',
                trade_notes TEXT NOT NULL DEFAULT '',
                visibility_mode TEXT NOT NULL DEFAULT 'friends_or_deal',
                updated_at TEXT NOT NULL
            );

            -- v6: Bilateral friendships (normalized undirected edge: user_low_id < user_high_id)
            CREATE TABLE IF NOT EXISTS friendships (
                id TEXT PRIMARY KEY,
                user_low_id TEXT NOT NULL,
                user_high_id TEXT NOT NULL,
                requester_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                blocked_by_id TEXT NOT NULL DEFAULT '',
                unfriended_by_id TEXT NOT NULL DEFAULT '',
                cooldown_until TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(user_low_id, user_high_id)
            );
            CREATE INDEX IF NOT EXISTS idx_friendships_low ON friendships(user_low_id, status);
            CREATE INDEX IF NOT EXISTS idx_friendships_high ON friendships(user_high_id, status);

            -- v6: PCB Plaza (Publish-by-Snapshot: strictly decoupled from private boards table)
            CREATE TABLE IF NOT EXISTS pcb_listings (
                id TEXT PRIMARY KEY,
                slug TEXT UNIQUE NOT NULL,
                author_id TEXT NOT NULL,
                author_name TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'original',
                source_board_id TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                general_info_md TEXT NOT NULL DEFAULT '',
                cover_image_id TEXT NOT NULL DEFAULT '',
                license_spdx TEXT NOT NULL DEFAULT '',
                original_author_name TEXT NOT NULL DEFAULT '',
                original_source_url TEXT NOT NULL DEFAULT '',
                original_license_note TEXT NOT NULL DEFAULT '',
                version_label TEXT NOT NULL DEFAULT 'v1.0',
                status TEXT NOT NULL DEFAULT 'published',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_pcb_listings_status ON pcb_listings(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_pcb_listings_author ON pcb_listings(author_id, created_at);

            CREATE TABLE IF NOT EXISTS pcb_listing_bom_items (
                id TEXT PRIMARY KEY,
                listing_id TEXT NOT NULL REFERENCES pcb_listings(id) ON DELETE CASCADE,
                lcsc_code TEXT NOT NULL DEFAULT '',
                part_name TEXT NOT NULL,
                spec_footprint TEXT NOT NULL DEFAULT '-',
                qty_per_board INTEGER NOT NULL DEFAULT 1,
                designators TEXT NOT NULL DEFAULT '',
                catalog_matched INTEGER NOT NULL DEFAULT 0,
                remark TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_pcb_listing_bom_listing ON pcb_listing_bom_items(listing_id, sort_order);

            CREATE TABLE IF NOT EXISTS pcb_listing_links (
                id TEXT PRIMARY KEY,
                listing_id TEXT NOT NULL REFERENCES pcb_listings(id) ON DELETE CASCADE,
                platform TEXT NOT NULL DEFAULT 'other',
                label TEXT NOT NULL,
                url TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_pcb_listing_links_listing ON pcb_listing_links(listing_id, sort_order);

            -- v6: Lightweight allowlist federation peers
            CREATE TABLE IF NOT EXISTS federation_peers (
                id TEXT PRIMARY KEY,
                peer_url TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                public_key_ed25519 TEXT NOT NULL DEFAULT '',
                trust_status TEXT NOT NULL DEFAULT 'allowed',
                last_synced_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            -- v6: Notice-and-takedown compliance audit log
            CREATE TABLE IF NOT EXISTS abuse_reports (
                id TEXT PRIMARY KEY,
                target_type TEXT NOT NULL,
                target_id TEXT NOT NULL,
                reporter_identity TEXT NOT NULL,
                evidence_text TEXT NOT NULL,
                takedown_status TEXT NOT NULL DEFAULT 'open',
                admin_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                handled_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_abuse_reports_target ON abuse_reports(target_type, target_id);

            -- v7: Single-use registration invite codes generated by Admin
            CREATE TABLE IF NOT EXISTS register_invites (
                code TEXT PRIMARY KEY,
                created_by TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                max_uses INTEGER NOT NULL DEFAULT 1,
                used_count INTEGER NOT NULL DEFAULT 0,
                used_by_member_id TEXT NOT NULL DEFAULT '',
                used_by_username TEXT NOT NULL DEFAULT '',
                revoked INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                used_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_register_invites_created ON register_invites(created_at DESC);
            """
        )

        conn.execute("BEGIN IMMEDIATE")
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        bom_cols = {r["name"] for r in conn.execute("PRAGMA table_info(bom_items)")}
        if "quote_source" not in bom_cols:
            conn.execute("ALTER TABLE bom_items ADD COLUMN quote_source TEXT NOT NULL DEFAULT 'jlc_sync'")
        if "reserved_qty" not in bom_cols:
            conn.execute("ALTER TABLE bom_items ADD COLUMN reserved_qty INTEGER NOT NULL DEFAULT 0")

        build_cols = {r["name"] for r in conn.execute("PRAGMA table_info(board_builds)")}
        if "bom_version_id" not in build_cols:
            conn.execute("ALTER TABLE board_builds ADD COLUMN bom_version_id INTEGER REFERENCES board_bom_versions(id)")
        purchase_cols = {r["name"] for r in conn.execute("PRAGMA table_info(purchase_requests)")}
        if "received_qty" not in purchase_cols:
            conn.execute("ALTER TABLE purchase_requests ADD COLUMN received_qty INTEGER NOT NULL DEFAULT 0")
            conn.execute("UPDATE purchase_requests SET received_qty = order_qty WHERE status = '已到货'")

        cols = {r["name"] for r in conn.execute("PRAGMA table_info(members)").fetchall()}
        if "username" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN username TEXT")
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_members_username ON members(username)")
        if "password_hash" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''")
        if "is_admin" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0")
        if "trade_platform" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN trade_platform TEXT NOT NULL DEFAULT '第三方平台'")
        if "trade_handle" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN trade_handle TEXT NOT NULL DEFAULT ''")
        if "trade_url" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN trade_url TEXT NOT NULL DEFAULT ''")
        if "trade_note" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN trade_note TEXT NOT NULL DEFAULT ''")
        if "avatar_url" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''")
        if "contact_info" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN contact_info TEXT NOT NULL DEFAULT ''")
        if "account_status" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN account_status TEXT NOT NULL DEFAULT 'active'")
        if "email" not in cols:
            conn.execute("ALTER TABLE members ADD COLUMN email TEXT NOT NULL DEFAULT ''")

        mr_cols = {r["name"] for r in conn.execute("PRAGMA table_info(material_requests)").fetchall()}
        if "trade_platform" not in mr_cols:
            conn.execute("ALTER TABLE material_requests ADD COLUMN trade_platform TEXT NOT NULL DEFAULT '第三方平台'")
        if "trade_link" not in mr_cols:
            conn.execute("ALTER TABLE material_requests ADD COLUMN trade_link TEXT NOT NULL DEFAULT ''")
        if "trade_order_no" not in mr_cols:
            conn.execute("ALTER TABLE material_requests ADD COLUMN trade_order_no TEXT NOT NULL DEFAULT ''")

        board_cols = {r["name"] for r in conn.execute("PRAGMA table_info(boards)").fetchall()}
        if "product_model" not in board_cols:
            conn.execute(
                "ALTER TABLE boards ADD COLUMN product_model TEXT NOT NULL DEFAULT '未归类型号'"
            )

        if version < 5:
            # Normalize legacy default platform name
            conn.execute(
                "UPDATE members SET trade_platform = '第三方平台' WHERE trade_platform IN ('闲鱼', '咸鱼')"
            )
            conn.execute(
                "UPDATE material_requests SET trade_platform = '第三方平台' WHERE trade_platform IN ('闲鱼', '咸鱼')"
            )
            conn.execute(
                "UPDATE market_demands SET trade_platform = '第三方平台' WHERE trade_platform IN ('闲鱼', '咸鱼')"
            )
            conn.execute(
                "UPDATE market_offers SET trade_platform = '第三方平台' WHERE trade_platform IN ('闲鱼', '咸鱼')"
            )

        # Optional env-based initial admin for headless deployments when DB is empty
        init_user = os.environ.get("STUDIO_INIT_ADMIN_USER", "").strip()
        init_pass = os.environ.get("STUDIO_INIT_ADMIN_PASS", "")
        member_count = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
        if member_count == 0 and init_user and init_pass:
            conn.execute(
                """
                INSERT INTO members (id, username, name, role, initials, department, password_hash, is_admin)
                VALUES (?, ?, ?, '管理员', ?, '工作室管理', ?, 1)
                """,
                (
                    f"u-{uuid.uuid4().hex[:12]}",
                    init_user,
                    init_user,
                    init_user[:1].upper(),
                    hash_password(init_pass),
                ),
            )

        # v6 backfill: ensure every member has separated public & trade profile rows
        now_ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        existing_members = conn.execute(
            """
            SELECT id, contact_info, trade_platform, trade_handle, trade_url, trade_note
            FROM members
            """
        ).fetchall()
        for m in existing_members:
            conn.execute(
                """
                INSERT OR IGNORE INTO member_public_profiles (member_id, bio, tags_json, social_links_json, avatar_image_id, updated_at)
                VALUES (?, '', '[]', '[]', '', ?)
                """,
                (m["id"], now_ts),
            )
            plat = (m["trade_platform"] or "第三方平台").strip() or "第三方平台"
            if plat in ("闲鱼", "咸鱼"):
                plat = "第三方平台"
            conn.execute(
                """
                INSERT OR IGNORE INTO member_trade_profiles (
                    member_id, wechat_or_im, trade_platform, trade_handle, trade_url,
                    shipping_region, trade_notes, visibility_mode, updated_at
                ) VALUES (?, ?, ?, ?, ?, '', ?, 'friends_or_deal', ?)
                """,
                (
                    m["id"],
                    m["contact_info"] or "",
                    plat,
                    m["trade_handle"] or "",
                    m["trade_url"] or "",
                    m["trade_note"] or "",
                    now_ts,
                ),
            )

        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS mcp_api_keys (
                id TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                key_hash TEXT NOT NULL UNIQUE,
                key_prefix TEXT NOT NULL,
                label TEXT NOT NULL DEFAULT 'AI Bridge',
                scope TEXT NOT NULL DEFAULT 'read_write',
                revoked INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                last_used_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_member
                ON mcp_api_keys(member_id, revoked);

            CREATE TABLE IF NOT EXISTS mcp_connections (
                id TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                client_name TEXT NOT NULL,
                client_version TEXT NOT NULL DEFAULT '',
                transport TEXT NOT NULL DEFAULT 'http',
                last_tool TEXT NOT NULL DEFAULT '',
                call_count INTEGER NOT NULL DEFAULT 0,
                connected_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL,
                UNIQUE(member_id, client_name, transport)
            );
            CREATE INDEX IF NOT EXISTS idx_mcp_connections_member
                ON mcp_connections(member_id, last_seen_at DESC);

            CREATE TABLE IF NOT EXISTS mcp_audit_logs (
                id TEXT PRIMARY KEY,
                member_id TEXT NOT NULL,
                client_name TEXT NOT NULL,
                transport TEXT NOT NULL DEFAULT 'http',
                tool_name TEXT NOT NULL,
                args_summary TEXT NOT NULL DEFAULT '',
                is_error INTEGER NOT NULL DEFAULT 0,
                result_summary TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mcp_audit_logs_member
                ON mcp_audit_logs(member_id, created_at DESC);
            """
        )

        mcp_key_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(mcp_api_keys)").fetchall()
        }
        if "scope" not in mcp_key_cols:
            conn.execute(
                "ALTER TABLE mcp_api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'read_write'"
            )

        if version < 9:
            conn.execute("PRAGMA user_version = 9")
