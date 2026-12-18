"""What the warehouse and the till may see: no purchase prices for the warehouse, a customer
search instead of the customer base for the cashier (admin/warehouse.py, admin/users.py)."""

import pytest

from app.models import UserRole
from tests.conftest import make_user

# ---------- The warehouse receives goods without the owner's prices ----------


def test_the_warehouse_sees_no_purchase_prices_and_cannot_set_them(client, auth, catalog, db):
    catalog["coco50"].cost_price = 60
    db.commit()
    vid = catalog["coco50"].id
    owner, warehouse = auth(UserRole.admin), auth(UserRole.warehouse)
    rid = client.post("/api/admin/receipts", json={}, headers=warehouse).json()["id"]

    r = client.post(f"/api/admin/receipts/{rid}/lines", json={"variant_id": vid}, headers=warehouse)
    assert r.status_code == 200
    seen = r.json()
    line = seen["items"][0]
    assert seen["costs_hidden"] is True and seen["total_cost"] is None
    assert line["cost_price"] is None and line["current_cost"] is None
    assert line["supplier_prices"] == []
    listed = client.get("/api/admin/receipts", headers=warehouse).json()[0]
    assert listed["total_cost"] is None and listed["costs_hidden"] is True

    # Typing a purchase price is the owner's; the quantity is the warehouse's.
    url = f"/api/admin/receipts/{rid}/lines/{line['id']}"
    for body in ({"cost_price": 1}, {"cost_price": None}, {"quantity": 2, "cost_price": 1}):
        r = client.patch(url, json=body, headers=warehouse)
        assert r.status_code == 403 and "владелец" in r.json()["detail"]
    priced = {"variant_id": catalog["coco100"].id, "cost_price": 1}
    r = client.post(f"/api/admin/receipts/{rid}/lines", json=priced, headers=warehouse)
    assert r.status_code == 403
    assert client.patch(url, json={"quantity": 2}, headers=warehouse).status_code == 200

    # The owner sees the line priced from the last cost, as before, and may change it.
    mine = client.get(f"/api/admin/receipts/{rid}", headers=owner).json()
    assert mine["costs_hidden"] is False and mine["total_cost"] == 120
    assert mine["items"][0]["cost_price"] == 60 and mine["items"][0]["current_cost"] == 60
    r = client.patch(url, json={"cost_price": 55}, headers=owner)
    assert r.status_code == 200 and r.json()["items"][0]["cost_price"] == 55

    posted = client.post(f"/api/admin/receipts/{rid}/post", headers=warehouse)
    assert posted.status_code == 200
    assert posted.json()["items"][0]["cost_price"] is None
    assert client.get(f"/api/admin/receipts/{rid}", headers=owner).json()["total_cost"] == 110


# ---------- The till finds a customer, it doesn't list them ----------


@pytest.fixture
def customers(db):
    people = [
        ("anna@example.com", "Анна Ким", "+7 701 111 22 33"),
        ("asel@example.com", "Асель Нурлан", "+7 702 444 55 66"),
    ] + [(f"c{i}@example.com", f"Покупатель {i}", None) for i in range(15)]
    users = []
    for email, name, phone in people:
        u = make_user(db, email)
        u.full_name, u.phone = name, phone
        users.append(u)
    db.commit()
    return users


def test_a_cashier_finds_a_customer_but_cannot_list_them_all(client, auth, customers):
    cashier, owner = auth(UserRole.cashier), auth(UserRole.admin)

    def find(**params):
        return client.get("/api/admin/users", params=params, headers=cashier)

    for params in ({}, {"q": "an"}, {"q": "  а "}, {"page_size": 200}):
        r = find(**params)
        assert r.status_code == 422 and "не меньше 3 символов" in r.json()["detail"]
    assert [u["email"] for u in find(q="Анна").json()["items"]] == ["anna@example.com"]
    # The phone in any spelling.
    for phone in ("87011112233", "701 111", "+7 (702) 444-55"):
        found = [u["email"] for u in find(q=phone).json()["items"]]
        assert found in (["anna@example.com"], ["asel@example.com"]), (phone, found)
    # An email only whole: a part of one would list everyone with it.
    assert find(q="@example.com").json()["items"] == []
    assert [u["email"] for u in find(q="ASEL@example.com").json()["items"]] == ["asel@example.com"]
    # At most ten, one page, whatever is asked.
    many = find(q="Покупатель", page_size=200, page=2).json()
    assert len(many["items"]) == 10 and many["total"] == 10 and many["page"] == 1
    # No customer by id either.
    anna = customers[0]
    assert client.get(f"/api/admin/users/{anna.id}", headers=cashier).status_code == 403

    # The owner's list is as before.
    everyone = client.get("/api/admin/users", headers=owner).json()
    assert everyone["total"] == len(customers) + 2
    assert client.get(f"/api/admin/users/{anna.id}", headers=owner).status_code == 200
