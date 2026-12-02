import json

from fastapi import HTTPException


def group_requirements(boards):
    """Combine demand by supplier code while retaining the matching designators."""
    parts = {}
    for board, count in boards:
        for line in json.loads(board["bom_preview_json"]):
            code = (line.get("lcscCode") or "").strip().upper()
            quantity = int(line.get("qtyPerBoard", 0))
            if not code or quantity <= 0:
                continue
            if code not in parts:
                parts[code] = {
                    "lcscCode": code,
                    "name": line.get("name") or code,
                    "footprint": line.get("footprint") or "-",
                    "refs": [],
                    "qtyPerBoard": 0,
                }
            part = parts[code]
            part["qtyPerBoard"] += quantity * count
            if line.get("designator") and line["designator"] != "-":
                part["refs"].append(line["designator"])
    for part in parts.values():
        part["designator"] = ", ".join(part.pop("refs")) or "-"
    return list(parts.values())


def load_selection(conn, quantities, owner_id: str):
    if not quantities or any(q <= 0 for q in quantities.values()):
        raise HTTPException(400, "请选择板卡并填写正整数数量")
    selection = []
    for board_id, qty in sorted(quantities.items()):
        board = conn.execute(
            "SELECT * FROM boards WHERE id = ? AND owner_id = ?",
            (board_id, owner_id),
        ).fetchone()
        if not board:
            raise HTTPException(404, "板卡不存在或无权访问")
        if not board["total_lines"]:
            raise HTTPException(400, f"{board['name']} 尚未关联 BOM")
        selection.append((board, qty))
    return selection


def stock_plan(conn, selection, owner_id: str):
    stock = dict(
        conn.execute(
            "SELECT UPPER(TRIM(lcsc_code)), SUM(MAX(0, quantity - COALESCE(reserved_qty, 0))) FROM bom_items WHERE owner_id = ? GROUP BY 1",
            (owner_id,),
        ).fetchall()
    )
    lines = group_requirements(selection)
    for line in lines:
        available = stock.get(line["lcscCode"], 0)
        line.update(
            stock=available,
            need=line["qtyPerBoard"],
            short=max(0, line["qtyPerBoard"] - available),
        )
    return lines
