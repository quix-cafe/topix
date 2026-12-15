"""Unit & HTTP tests for audio streaming (Range, suffix Range, HEAD, MIME sniffing, traversal, CORS)."""

from __future__ import annotations

import asyncio
import tempfile
from pathlib import Path
from urllib.parse import quote

import httpx

from app.config import settings
from app.main import app


async def run_tests() -> None:
    orig_audio_dir = settings.audio_dir
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        # Valid MP4/M4A payload with distinct tail bytes (simulating moov-at-end)
        mp4_name = "[+++__] Sample Set {01:23}.m4a"
        mp4_body = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A " + b"A" * 200 + b"MOOV_TAIL_012345"
        (root / mp4_name).write_bytes(mp4_body)

        # Misnamed MP3 stored with .m4a extension (matching real recordings in the library)
        mp3_in_m4a_name = "[+++++] legacy voice {02:00}.m4a"
        mp3_body = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x00" + b"B" * 100
        (root / mp3_in_m4a_name).write_bytes(mp3_body)

        # Outside file to test traversal rejection
        outside = root.parent / "topix_outside_probe.m4a"
        outside.write_bytes(b"secret")

        settings.audio_dir = root
        try:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                enc_mp4 = quote(mp4_name)
                enc_mp3 = quote(mp3_in_m4a_name)

                # 1. Full GET /api/audio/{filename}
                r = await client.get(f"/api/audio/{enc_mp4}")
                assert r.status_code == 200, r.text
                assert r.headers["content-type"] == "audio/mp4"
                assert r.headers.get("accept-ranges") == "bytes"
                assert "etag" in r.headers and "last-modified" in r.headers
                assert r.content == mp4_body

                # 2. HEAD on both /api/audio and /api/v2/audio
                for prefix in ("/api/audio", "/api/v2/audio"):
                    r = await client.head(f"{prefix}/{enc_mp4}")
                    assert r.status_code == 200, f"HEAD {prefix} returned {r.status_code}"
                    assert r.headers["content-length"] == str(len(mp4_body))
                    assert r.headers["content-type"] == "audio/mp4"
                    assert r.content == b""

                # 3. Leading byte range (e.g. Safari/mobile 0-1 probe)
                r = await client.get(f"/api/audio/{enc_mp4}", headers={"Range": "bytes=0-1"})
                assert r.status_code == 206, r.text
                assert r.headers["content-range"] == f"bytes 0-1/{len(mp4_body)}"
                assert r.content == mp4_body[:2]

                # 4. Suffix range (moov-at-end probe: bytes=-16 must return LAST 16 bytes)
                r = await client.get(f"/api/audio/{enc_mp4}", headers={"Range": "bytes=-16"})
                assert r.status_code == 206, r.text
                assert r.content == b"MOOV_TAIL_012345", f"got {r.content!r}"
                assert r.headers["content-range"] == f"bytes {len(mp4_body) - 16}-{len(mp4_body) - 1}/{len(mp4_body)}"

                # 5. Out-of-bounds range -> 416
                r = await client.get(f"/api/audio/{enc_mp4}", headers={"Range": "bytes=999999-"})
                assert r.status_code == 416, f"expected 416, got {r.status_code}"

                # 6. Misnamed MP3-in-.m4a sniffed as audio/mpeg on both routes
                for prefix in ("/api/audio", "/api/v2/audio"):
                    r = await client.get(f"{prefix}/{enc_mp3}", headers={"Range": "bytes=0-9"})
                    assert r.status_code == 206
                    assert r.headers["content-type"] == "audio/mpeg", f"{prefix}: {r.headers['content-type']}"
                    assert r.content == mp3_body[:10]

                # 7. Path traversal rejected
                r = await client.get(f"/api/audio/..%2F{outside.name}")
                assert r.status_code == 404, f"expected 404, got {r.status_code}"

                # 8. CORS allows LAN & Tailscale origins and rejects untrusted public origins
                for origin in (
                    "https://topix.tail1234.ts.net",
                    "http://192.168.1.5:5173",
                    "http://100.125.65.89",
                    "http://mybox.local:5173",
                ):
                    r = await client.options(
                        "/api/transcripts",
                        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
                    )
                    assert r.status_code == 200, f"CORS failed for {origin}: {r.status_code}"
                    assert r.headers.get("access-control-allow-origin") == origin

                r = await client.options(
                    "/api/transcripts",
                    headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
                )
                assert r.headers.get("access-control-allow-origin") is None
        finally:
            settings.audio_dir = orig_audio_dir
            outside.unlink(missing_ok=True)

    print("AUDIO STREAMING TESTS: ok")


if __name__ == "__main__":
    asyncio.run(run_tests())
