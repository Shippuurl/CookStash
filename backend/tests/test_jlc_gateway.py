import unittest

import httpx

from app.jlc_sync import discover_gateway, fetch_jlc_part_quote


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    async def test_discovers_connected_window_after_port_change(self):
        def respond(request):
            self.assertEqual(request.url.host, "127.0.0.1")
            self.assertEqual(request.url.path, "/health")
            if request.url.port == 49620:
                return httpx.Response(200, json={"status": "ok", "service": "other"})
            port = request.url.port
            return httpx.Response(200, json={"status": "ok", "service": "easyeda-bridge",
                                  "edaConnected": port == 49622, "activeWindowId": "window" if port == 49622 else None})
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            self.assertEqual(await discover_gateway(client, 49621), (49622, "window"))

    async def test_failed_quote_is_distinct_from_out_of_stock(self):
        data = {"productCode": "C123", "stockNumber": 0, "productPriceList": []}
        async with httpx.AsyncClient(transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"code": 200, "result": data})
        )) as client:
            self.assertEqual((await fetch_jlc_part_quote("C123", client))["sync_status"], "stale")
            self.assertIsNone(await fetch_jlc_part_quote("C456", client))
            data["stockNumber"] = 100
            self.assertIsNone(await fetch_jlc_part_quote("C123", client))
            data["productPriceList"] = [{"ladder": 10, "usdPrice": 0.09}, {"ladder": 1, "usdPrice": 0.1}]
            self.assertEqual((await fetch_jlc_part_quote("C123", client))["unit_price"], 0.1)
