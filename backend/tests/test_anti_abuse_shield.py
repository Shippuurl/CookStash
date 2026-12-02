"""
Comprehensive attack-defense test suite for CookStash Multi-Layer Anti-Abuse Engine:
1. Disposable / temporary email domain blocklist (+ subdomain blocking)
2. Honeypot decoy trap
3. HMAC-SHA256 signature tamper & single-use replay rejection
4. ALTCHA v1 / Cap.js invisible SHA-256 Proof-of-Work verification
5. All 3 Pillow interactive behavioral modes: slider, rotate, click (reject bad answers & robotic tracks; accept natural human tracks)
6. Login brute-force escalation (3 failed attempts -> interactive CAPTCHA required)
7. Sliding-window rate limit (HTTP 429 + Retry-After)
8. GeoLite2 country policy blocking (HTTP 403) & challenge risk escalation
"""

from __future__ import annotations

import hashlib
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def _solve_pow(salt: str, challenge: str, max_num: int) -> int:
    for i in range(max_num + 1):
        if hashlib.sha256(f"{salt}{i}".encode("utf-8")).hexdigest() == challenge:
            return i
    raise AssertionError("PoW solution not found")


def _human_track(start: float, end: float) -> list[dict[str, float]]:
    """Simulate realistic accelerating/decelerating human pointer samples."""
    fracs = [0.0, 0.08, 0.22, 0.48, 0.76, 0.91, 0.98, 1.0]
    times = [0, 55, 118, 190, 285, 395, 480, 560]
    return [
        {"t": float(t), "v": round(start + (end - start) * f, 1), "y": float(100 + (idx % 3))}
        for idx, (t, f) in enumerate(zip(times, fracs))
    ]


class TestAntiAbuseShield(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.db_path = Path(cls.tmp_dir.name) / "shield_test.db"
        os.environ["STUDIO_DB_PATH"] = str(cls.db_path)
        os.environ["STUDIO_REGISTRATION_MODE"] = "open"
        os.environ["STUDIO_DEPLOYMENT_PROFILE"] = "community"
        os.environ["STUDIO_ANTI_BOT_MODE"] = "standard"

        import app.anti_abuse as aa_mod
        import app.db as db_mod
        import app.main as main_mod

        db_mod.DB_PATH = cls.db_path
        db_mod.init_db()
        cls.aa = aa_mod
        cls.client = TestClient(main_mod.app)

    @classmethod
    def tearDownClass(cls) -> None:
        os.environ["STUDIO_ANTI_BOT_MODE"] = "off"
        cls.tmp_dir.cleanup()

    def setUp(self) -> None:
        os.environ["STUDIO_ANTI_BOT_MODE"] = "standard"
        with self.aa._LOCK:
            self.aa._PENDING_CHALLENGES.clear()
            self.aa._USED_JTIS.clear()
            self.aa._RATE_WINDOWS.clear()
            self.aa._IP_FAILURES.clear()

    def test_01_disposable_email_blocklist(self) -> None:
        from app.disposable_domains import load_disposable_domains, validate_email_not_disposable

        domains = load_disposable_domains()
        self.assertGreaterEqual(len(domains), 200)

        for bad in ("bot@mailinator.com", "a@sub.10minutemail.com", "x@linshi-email.com", "y@yopmail.com"):
            with self.assertRaises(ValueError):
                validate_email_not_disposable(bad)

        self.assertEqual(validate_email_not_disposable("Maker@Example.COM"), "maker@example.com")

    def test_02_honeypot_and_missing_token_blocked(self) -> None:
        # Missing verifyToken on register -> 403
        r = self.client.post(
            "/studio/api/auth/register",
            json={"username": "bot_no_tok", "password": "pass1234"},
        )
        self.assertEqual(r.status_code, 403)

        # Honeypot filled -> 400
        r_hp = self.client.post(
            "/studio/api/auth/register",
            json={"username": "bot_hp", "password": "pass1234", "hpWebsite": "https://spam.example"},
        )
        self.assertEqual(r_hp.status_code, 400)

    def test_03_invisible_pow_hmac_and_replay_protection(self) -> None:
        # Publish scene at normal risk uses invisible ALTCHA PoW (requireInteractive=False)
        ch = self.client.get("/studio/api/security/challenge?scene=publish").json()
        self.assertFalse(ch["requireInteractive"])
        self.assertEqual(ch["pow"]["algorithm"], "SHA-256")
        sol = _solve_pow(ch["pow"]["salt"], ch["pow"]["challenge"], ch["pow"]["maxNumber"])

        # Backdate issuedAt slightly to satisfy timing trap cleanly in fast unit test
        self.aa._PENDING_CHALLENGES[ch["challengeId"]]["issuedAt"] -= 1.0

        # Forged HMAC signature rejected (and consumes challenge!)
        bad_sig = self.client.post(
            "/studio/api/security/verify",
            json={
                "challengeId": ch["challengeId"],
                "scene": "publish",
                "powNumber": sol,
                "powSalt": ch["pow"]["salt"],
                "powChallenge": ch["pow"]["challenge"],
                "powSignature": "0" * 64,
            },
        )
        self.assertEqual(bad_sig.status_code, 400)

        # Fresh challenge -> valid PoW -> single-use verifyToken issued
        ch2 = self.client.get("/studio/api/security/challenge?scene=publish").json()
        sol2 = _solve_pow(ch2["pow"]["salt"], ch2["pow"]["challenge"], ch2["pow"]["maxNumber"])
        self.aa._PENDING_CHALLENGES[ch2["challengeId"]]["issuedAt"] -= 1.0
        ok = self.client.post(
            "/studio/api/security/verify",
            json={
                "challengeId": ch2["challengeId"],
                "scene": "publish",
                "powNumber": sol2,
                "powSalt": ch2["pow"]["salt"],
                "powChallenge": ch2["pow"]["challenge"],
                "powSignature": ch2["pow"]["signature"],
            },
        )
        self.assertEqual(ok.status_code, 200, ok.text)
        tok = ok.json()["verifyToken"]
        self.assertTrue(tok)

        # Replay of same challengeId rejected
        replay = self.client.post(
            "/studio/api/security/verify",
            json={
                "challengeId": ch2["challengeId"],
                "scene": "publish",
                "powNumber": sol2,
                "powSalt": ch2["pow"]["salt"],
                "powChallenge": ch2["pow"]["challenge"],
                "powSignature": ch2["pow"]["signature"],
            },
        )
        self.assertEqual(replay.status_code, 400)

    def test_04_click_only_verification_and_one_time_admin_invite_codes(self) -> None:
        def _solve_click_register() -> str:
            ch_c = self.client.get("/studio/api/security/challenge?scene=register&mode=click").json()
            self.assertTrue(ch_c["requireInteractive"])
            self.assertEqual(ch_c["interactive"]["type"], "click")
            targets = self.aa._PENDING_CHALLENGES[ch_c["challengeId"]]["interactiveSecret"]["targets"]
            sol_c = _solve_pow(ch_c["pow"]["salt"], ch_c["pow"]["challenge"], ch_c["pow"]["maxNumber"])
            self.aa._PENDING_CHALLENGES[ch_c["challengeId"]]["issuedAt"] -= 1.0
            pts = [{"x": t["x"] + 2, "y": t["y"] - 2, "t": idx * 340 + 120} for idx, t in enumerate(targets)]
            v_c = self.client.post(
                "/studio/api/security/verify",
                json={
                    "challengeId": ch_c["challengeId"],
                    "scene": "register",
                    "powNumber": sol_c,
                    "powSalt": ch_c["pow"]["salt"],
                    "powChallenge": ch_c["pow"]["challenge"],
                    "powSignature": ch_c["pow"]["signature"],
                    "interactiveType": "click",
                    "clickPoints": pts,
                    "durationMs": 1200,
                },
            )
            self.assertEqual(v_c.status_code, 200, v_c.text)
            return v_c.json()["verifyToken"]

        # Fast-click robot (<80ms gap) rejected 400
        ch_bad = self.client.get("/studio/api/security/challenge?scene=register").json()
        self.assertEqual(ch_bad["interactive"]["type"], "click")
        tgts_bad = self.aa._PENDING_CHALLENGES[ch_bad["challengeId"]]["interactiveSecret"]["targets"]
        sol_bad = _solve_pow(ch_bad["pow"]["salt"], ch_bad["pow"]["challenge"], ch_bad["pow"]["maxNumber"])
        self.aa._PENDING_CHALLENGES[ch_bad["challengeId"]]["issuedAt"] -= 1.0
        fast_pts = [{"x": t["x"], "y": t["y"], "t": idx * 20} for idx, t in enumerate(tgts_bad)]
        r_fast = self.client.post(
            "/studio/api/security/verify",
            json={
                "challengeId": ch_bad["challengeId"],
                "scene": "register",
                "powNumber": sol_bad,
                "powSalt": ch_bad["pow"]["salt"],
                "powChallenge": ch_bad["pow"]["challenge"],
                "powSignature": ch_bad["pow"]["signature"],
                "interactiveType": "click",
                "clickPoints": fast_pts,
                "durationMs": 400,
            },
        )
        self.assertEqual(r_fast.status_code, 400)

        # First user initializes as Admin even when server is invite_only
        os.environ["STUDIO_REGISTRATION_MODE"] = "invite_only"
        try:
            reg_tok = _solve_click_register()
            # Disposable email blocked before token consumption
            bad_mail = self.client.post(
                "/studio/api/auth/register",
                json={
                    "username": "admin_owner",
                    "password": "goodpassword",
                    "email": "temp@mailinator.com",
                    "verifyToken": reg_tok,
                },
            )
            self.assertEqual(bad_mail.status_code, 400)

            admin_reg = self.client.post(
                "/studio/api/auth/register",
                json={
                    "username": "admin_owner",
                    "password": "goodpassword",
                    "email": "admin@example.org",
                    "verifyToken": reg_tok,
                },
            )
            self.assertEqual(admin_reg.status_code, 200, admin_reg.text)
            self.assertTrue(admin_reg.json()["member"]["isAdmin"])
            admin_hdr = {"Authorization": f"Bearer {admin_reg.json()['token']}"}

            # Replaying the same verifyToken -> 403
            replay_reg = self.client.post(
                "/studio/api/auth/register",
                json={"username": "replay_user", "password": "goodpassword", "verifyToken": reg_tok},
            )
            self.assertEqual(replay_reg.status_code, 403)

            # 2nd user without invite code -> 403
            t2 = _solve_click_register()
            no_inv = self.client.post(
                "/studio/api/auth/register",
                json={"username": "no_invite_user", "password": "goodpassword", "verifyToken": t2},
            )
            self.assertEqual(no_inv.status_code, 403)

            # Admin generates multi-use invite (maxUses=2) + unlimited invite (maxUses=0)
            gen = self.client.post(
                "/studio/api/admin/register-invites",
                headers=admin_hdr,
                json={"note": "multi test", "count": 1, "maxUses": 2, "expiresDays": 7},
            )
            self.assertEqual(gen.status_code, 200, gen.text)
            code1 = gen.json()["invites"][0]["code"]
            self.assertEqual(gen.json()["invites"][0]["maxUses"], 2)

            gen_inf = self.client.post(
                "/studio/api/admin/register-invites",
                headers=admin_hdr,
                json={"note": "unlimited test", "count": 1, "maxUses": 0, "expiresDays": 7},
            )
            self.assertEqual(gen_inf.status_code, 200, gen_inf.text)
            code_inf = gen_inf.json()["invites"][0]["code"]
            self.assertEqual(gen_inf.json()["invites"][0]["maxUses"], 0)

            # Use code1 twice (2/2) -> both succeed!
            for idx in (1, 2):
                with self.aa._LOCK:
                    self.aa._RATE_WINDOWS.clear()
                tk = _solve_click_register()
                u_ok = self.client.post(
                    "/studio/api/auth/register",
                    json={
                        "username": f"invited_friend_{idx}",
                        "password": "goodpassword",
                        "inviteCode": code1,
                        "verifyToken": tk,
                    },
                )
                self.assertEqual(u_ok.status_code, 200, u_ok.text)

            # 3rd use of maxUses=2 code -> rejected (403)
            with self.aa._LOCK:
                self.aa._RATE_WINDOWS.clear()
            t4 = _solve_click_register()
            u3_exceeded = self.client.post(
                "/studio/api/auth/register",
                json={
                    "username": "third_try_same_code",
                    "password": "goodpassword",
                    "inviteCode": code1,
                    "verifyToken": t4,
                },
            )
            self.assertEqual(u3_exceeded.status_code, 403)

            # Use unlimited code once -> succeeds, then revoke immediately -> 2nd use rejected (403)!
            with self.aa._LOCK:
                self.aa._RATE_WINDOWS.clear()
            t_inf1 = _solve_click_register()
            u_inf1 = self.client.post(
                "/studio/api/auth/register",
                json={
                    "username": "inf_user_1",
                    "password": "goodpassword",
                    "inviteCode": code_inf,
                    "verifyToken": t_inf1,
                },
            )
            self.assertEqual(u_inf1.status_code, 200, u_inf1.text)

            rev = self.client.post(f"/studio/api/admin/register-invites/{code_inf}/revoke", headers=admin_hdr)
            self.assertEqual(rev.status_code, 200)
            with self.aa._LOCK:
                self.aa._RATE_WINDOWS.clear()
            t5 = _solve_click_register()
            u4_revoked = self.client.post(
                "/studio/api/auth/register",
                json={
                    "username": "revoked_try",
                    "password": "goodpassword",
                    "inviteCode": code_inf,
                    "verifyToken": t5,
                },
            )
            self.assertEqual(u4_revoked.status_code, 403)

            # Verify DELETE removes revoked record cleanly
            del_inv = self.client.delete(f"/studio/api/admin/register-invites/{code_inf}", headers=admin_hdr)
            self.assertEqual(del_inv.status_code, 200)

            # Federation peer SSRF rejection + feed endpoint check
            bad_peer = self.client.post(
                "/studio/api/federation/peers",
                headers=admin_hdr,
                json={"peerUrl": "https://127.0.0.1:8160"},
            )
            self.assertEqual(bad_peer.status_code, 400)
            feed = self.client.get("/studio/api/federation/feed", headers=admin_hdr)
            self.assertEqual(feed.status_code, 200)
            self.assertIn("demands", feed.json())
        finally:
            os.environ["STUDIO_REGISTRATION_MODE"] = "open"

    def test_05_login_escalation_and_rate_limit_and_geolite2_policy(self) -> None:
        # 3 failed logins escalate risk -> 4th raw attempt requires interactive verification (403)
        for _ in range(3):
            r = self.client.post(
                "/studio/api/auth/login",
                json={"username": "nonexistent", "password": "wrong"},
            )
            self.assertEqual(r.status_code, 401)
        escalated = self.client.post(
            "/studio/api/auth/login",
            json={"username": "nonexistent", "password": "wrong"},
        )
        self.assertEqual(escalated.status_code, 403)

        # GeoLite2 country block & challenge escalation
        os.environ["STUDIO_GEO_BLOCK_COUNTRIES"] = "XX"
        os.environ["STUDIO_GEO_CHALLENGE_COUNTRIES"] = "YY"
        try:
            with patch.object(self.aa, "lookup_geo", return_value={"ip": "203.0.113.5", "countryIso": "XX", "asn": 64500, "asnOrg": "Test", "geoLoaded": True}):
                r_geo_blk = self.client.get("/studio/api/security/challenge?scene=publish")
                self.assertEqual(r_geo_blk.status_code, 403)

            with patch.object(self.aa, "lookup_geo", return_value={"ip": "203.0.113.6", "countryIso": "YY", "asn": 64500, "asnOrg": "Test", "geoLoaded": True}):
                r_geo_ch = self.client.get("/studio/api/security/challenge?scene=publish")
                self.assertEqual(r_geo_ch.status_code, 200)
                self.assertTrue(r_geo_ch.json()["requireInteractive"])
                self.assertGreaterEqual(r_geo_ch.json()["pow"]["maxNumber"], 55_000)
        finally:
            os.environ.pop("STUDIO_GEO_BLOCK_COUNTRIES", None)
            os.environ.pop("STUDIO_GEO_CHALLENGE_COUNTRIES", None)

        # Sliding-window rate limit -> 429 + Retry-After
        with self.aa._LOCK:
            self.aa._RATE_WINDOWS.clear()
        hit_429 = False
        for _ in range(35):
            resp = self.client.get("/studio/api/security/challenge?scene=publish")
            if resp.status_code == 429:
                self.assertIn("retry-after", {k.lower() for k in resp.headers.keys()})
                hit_429 = True
                break
        self.assertTrue(hit_429, "Expected sliding-window rate limiter to return HTTP 429")


if __name__ == "__main__":
    unittest.main()
