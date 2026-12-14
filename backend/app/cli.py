"""Management commands.

python -m app.cli create-admin admin@example.com 'password'
python -m app.cli import-catalog ../data/catalog.xlsx [--sheet NAME] [--dry-run]
python -m app.cli template ../data/catalog_template.xlsx
python -m app.cli seed-demo
python -m app.cli migrate
python -m app.cli create-decants [--apply] [--product ID|words]
python -m app.cli attach-photos manifest.json [--apply]
python -m app.cli attach-decant-images [--apply] [--force] [--product ID|words]
"""

import argparse
import json
import os
import sys
from pathlib import Path

from sqlalchemy import select

from app.db import SessionLocal
from app.migrations import migrate
from app.models import Product, User, UserRole
from app.security import MAX_PASSWORD_BYTES, hash_password
from app.services import bottles, decant_images, decants, storage
from app.services.importer import build_template, import_catalog


def create_admin(email: str, password: str) -> None:
    email = email.strip().lower()
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        if user is None:
            user = User(email=email, password_hash=hash_password(password), role=UserRole.admin)
            db.add(user)
            action = "created"
        else:
            user.role = UserRole.admin
            user.is_active = True
            user.password_hash = hash_password(password)
            user.token_version += 1
            action = "updated"
        db.commit()
    print(f"Admin {email} {action}")


def import_cmd(path: str, sheet: str | None, dry_run: bool) -> int:
    p = Path(path)
    with SessionLocal() as db:
        report = import_catalog(db, p.read_bytes(), p.name, sheet=sheet, dry_run=dry_run)
    print(json.dumps(report.model_dump(), ensure_ascii=False, indent=2))
    return 0


def photos_to_r2(directory: Path | None, links_only: bool) -> int:
    if not storage.use_bucket():
        print("R2 is not set up: fill in the five R2_* variables first", file=sys.stderr)
        return 1
    if not links_only:
        folder = directory or bottles.default_dir()
        if not folder.is_dir():
            print(f"No folder {folder}", file=sys.stderr)
            return 1
        print(f"Uploaded {bottles.upload(folder)} photos to R2 ({bottles.KEY_PREFIX})")
    with SessionLocal() as db:
        changed = bottles.relink(db)
        db.commit()
    print(f"Links moved to R2: {changed}")
    return 0


def attach_photos(manifest: Path, apply: bool) -> int:
    entries = bottles.load_manifest(manifest)
    with SessionLocal() as db:
        done = bottles.attach_missing(db, entries)
        counts: dict[str, int] = {}
        for pid, action, detail in done:
            counts[action] = counts.get(action, 0) + 1
            print(f"{pid}: {action}  {detail}")
        print("Total:", counts)
        if apply:
            db.commit()
            print(f"Applied: {counts.get('set', 0)} products got a photo")
        else:
            db.rollback()
            print("Dry run: nothing was written. Add --apply to write.")
    return 1 if counts.get("no file") or counts.get("no product") or counts.get("ambiguous") else 0


def _pilot(db, query: str | None) -> tuple[set[int] | None, int]:
    """The products a pilot run is limited to (--product), None for all; exit code 1 if not one."""
    if not query:
        return None, 0
    found = decants.find_products(db, query)
    if len(found) != 1:
        print(
            f"--product {query!r} matches {len(found)} products, need exactly one:", file=sys.stderr
        )
        for p in found[:10]:
            print(f"  #{p.id} {p.brand.name} {p.name}", file=sys.stderr)
        return None, 1
    print(f"Only #{found[0].id} {found[0].brand.name} {found[0].name}")
    return {found[0].id}, 0


def attach_decant_images(
    apply: bool,
    force: bool,
    directory: Path | None,
    composites: Path | None = None,
    product: str | None = None,
) -> int:
    with SessionLocal() as db:
        only, bad = _pilot(db, product)
        if bad:
            return bad
        try:
            found = decant_images.load_manifest(composites) if composites else None
            plans = decant_images.plan(
                db, directory=directory, force=force, composites=found, only=only
            )
        except decant_images.DecantsUnavailable as exc:
            print(f"Decants are not available yet: {exc}", file=sys.stderr)
            return 2
        for p in plans:
            label = f"#{p.variant_id} {p.product} {p.volume_ml} мл"
            print(f"{label}: {p.action} ({p.source})  {p.current} -> {p.target}")
        counts: dict[str, int] = {}
        for p in plans:
            counts[p.action] = counts.get(p.action, 0) + 1
        print("Total:", counts or "no decant variants")
        if apply:
            changed = decant_images.apply(db, plans)
            db.commit()
            print(f"Applied: {changed} variants changed")
        else:
            print("Dry run: nothing written. Add --apply to write.")
    return 0


def create_decants(apply: bool, product: str | None = None) -> int:
    with SessionLocal() as db:
        only, bad = _pilot(db, product)
        if bad:
            return bad
        found = decants.create_missing(db, apply=apply, only=only)
        made = found["created"]
        print(
            "Decants "
            + ("created" if apply else "to create")
            + ": "
            + ", ".join(f"{size} мл: {n}" for size, n in made.items())
            + f" (total {sum(made.values())})"
        )
        print(
            f"Already there: {found['already']}; "
            f"products that are not perfume: {found['not_perfume']}"
        )
        for line in found["samples"]:
            print("  ", line)
        if apply:
            db.commit()
            print(
                "Done: hidden, price 0, stock 0. Price them in the admin panel "
                "and tick «Показывать на сайте»."
            )
        else:
            db.rollback()
            print("Dry run: nothing written. Add --apply to write.")
    return 0


def bootstrap() -> None:
    email, password = os.environ.get("ADMIN_EMAIL"), os.environ.get("ADMIN_PASSWORD")
    if email and password:
        with SessionLocal() as db:
            exists = db.scalar(select(User.id).where(User.email == email.strip().lower()))
        if exists:
            print(f"Admin {email} already exists — left unchanged")
        elif len(password) < 8:
            print("ADMIN_PASSWORD must be at least 8 characters — admin not created")
        elif len(password.encode()) > MAX_PASSWORD_BYTES:
            print(f"ADMIN_PASSWORD must be at most {MAX_PASSWORD_BYTES} bytes — admin not created")
        else:
            create_admin(email, password)
    if os.environ.get("SEED_DEMO", "").lower() in {"1", "true", "yes"}:
        with SessionLocal() as db:
            empty = db.scalar(select(Product.id).limit(1)) is None
        if empty:
            from app.seed import seed_demo

            seed_demo()
        else:
            print("Catalog is not empty — demo data skipped")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("create-admin", help="create or promote an admin user")
    p.add_argument("email")
    p.add_argument("password")

    p = sub.add_parser("import-catalog", help="import brands/products from .xlsx or .csv")
    p.add_argument("path")
    p.add_argument("--sheet")
    p.add_argument("--dry-run", action="store_true")

    p = sub.add_parser("template", help="write an empty import template (.xlsx)")
    p.add_argument("path")

    sub.add_parser("seed-demo", help="fill the catalog with demo products, prices and users")
    sub.add_parser("bootstrap", help="create admin / demo data from environment variables")
    sub.add_parser("migrate", help="apply migrations; check a database newer than the code")

    p = sub.add_parser(
        "photos-to-r2", help="upload frontend/public/bottles to R2 and point the catalog at it"
    )
    p.add_argument("--dir", type=Path, help="the photos folder (default: frontend/public/bottles)")
    p.add_argument("--links-only", action="store_true", help="only move /bottles/ links to R2")

    p = sub.add_parser(
        "attach-photos",
        help="give products without a photo the bottle photo listed in a manifest (dry run)",
    )
    p.add_argument("manifest", type=Path, help="JSON list of {id, file} (file in bottles/)")
    p.add_argument("--apply", action="store_true", help="write the links")

    p = sub.add_parser(
        "attach-decant-images",
        help="point decant variants at the vial picture of their volume (dry run by default)",
    )
    p.add_argument("--apply", action="store_true", help="write the changes")
    p.add_argument("--force", action="store_true", help="also replace photos set by hand")
    p.add_argument("--composites", type=Path, help="manifest.json of scripts/decant_batch.py")
    p.add_argument("--dir", type=Path, help="pictures folder (default: frontend/public/decants)")
    p.add_argument("--product", help="only this product: its id, or words of «бренд название»")

    p = sub.add_parser(
        "create-decants",
        help="make hidden 3/5/10 ml decants for every perfume that has none (dry run by default)",
    )
    p.add_argument("--apply", action="store_true", help="write the decants")
    p.add_argument("--product", help="only this product: its id, or words of «бренд название»")

    args = parser.parse_args(argv)
    if args.cmd == "create-admin":
        if len(args.password) < 8:
            print("Password must be at least 8 characters", file=sys.stderr)
            return 1
        if len(args.password.encode()) > MAX_PASSWORD_BYTES:
            print(f"Password must be at most {MAX_PASSWORD_BYTES} bytes", file=sys.stderr)
            return 1
        create_admin(args.email, args.password)
    elif args.cmd == "import-catalog":
        return import_cmd(args.path, args.sheet, args.dry_run)
    elif args.cmd == "template":
        Path(args.path).write_bytes(build_template())
        print(f"Template written to {args.path}")
    elif args.cmd == "seed-demo":
        from app.seed import seed_demo

        seed_demo()
    elif args.cmd == "bootstrap":
        bootstrap()
    elif args.cmd == "migrate":
        return migrate()
    elif args.cmd == "photos-to-r2":
        return photos_to_r2(args.dir, args.links_only)
    elif args.cmd == "attach-photos":
        return attach_photos(args.manifest, args.apply)
    elif args.cmd == "create-decants":
        return create_decants(args.apply, args.product)
    elif args.cmd == "attach-decant-images":
        return attach_decant_images(args.apply, args.force, args.dir, args.composites, args.product)
    return 0


if __name__ == "__main__":
    sys.exit(main())
