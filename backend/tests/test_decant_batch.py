"""scripts/decant_batch.py runs from any folder (deploy/vps/decants.sh calls it in a container)."""

import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "decant_batch.py"


def test_the_batch_script_imports_from_another_folder(tmp_path):
    # --help runs the module's imports (decant_images and the app's storage): the failure on the
    # server was `No module named 'app'` only once an upload started.
    done = subprocess.run(
        [sys.executable, str(SCRIPT), "--help"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert "--upload" in done.stdout


def test_upload_without_r2_is_refused(tmp_path):
    done = subprocess.run(
        [sys.executable, str(SCRIPT), "--out", str(tmp_path), "--upload"],
        cwd=tmp_path,
        env={"PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 2
    assert "R2_" in done.stderr


def test_a_rendered_product_is_uploaded_without_drawing_it_again(tmp_path, monkeypatch):
    import io
    import json

    from PIL import Image, ImageDraw

    sys.path.insert(0, str(SCRIPT.parent))
    import decant_batch as batch

    im = Image.new("RGB", (600, 600), "white")
    ImageDraw.Draw(im).rectangle((250, 100, 350, 520), fill=(60, 20, 30))
    buf = io.BytesIO()
    im.save(buf, "JPEG")
    product = {"id": 7, "name": "Aventus", "brand": {"name": "Creed"}, "kind": "perfume"}
    product["image_url"] = "https://example.test/a.jpg"
    monkeypatch.setattr(batch, "catalog", lambda api: [product])
    monkeypatch.setattr(batch, "photo_bytes", lambda url, site: buf.getvalue())
    monkeypatch.setattr(batch.storage, "use_bucket", lambda: True)
    saved = []
    monkeypatch.setattr(
        batch.storage,
        "save",
        lambda key, data, ctype: saved.append(key) or f"https://r2.test/{key}",
    )
    rendered = []

    def fake_render(items, out, png=True):
        rendered.append(sorted(items))
        out.mkdir(parents=True, exist_ok=True)
        for stem in items:
            (out / f"{stem}.webp").write_bytes(b"webp")

    monkeypatch.setattr(batch.di, "render", fake_render)

    out = tmp_path / "out"
    assert batch.main(["--out", str(out)]) == 0  # rendered, not uploaded
    manifest = json.loads((out / "manifest.json").read_text())
    assert "urls" not in manifest["7"] and not saved

    assert batch.main(["--out", str(out), "--only-changed", "--upload"]) == 0
    manifest = json.loads((out / "manifest.json").read_text())
    assert len(rendered) == 1  # not drawn a second time
    assert sorted(manifest["7"]["urls"]) == ["10", "3", "5"]
    assert all(u.startswith("https://r2.test/decants/7/") for u in manifest["7"]["urls"].values())
    assert len(saved) == 3
