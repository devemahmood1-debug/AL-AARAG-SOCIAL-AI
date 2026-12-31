#!/usr/bin/env python3
"""Import encrypted provider credentials into one Cloudflare Worker in a single bulk request.

Plaintext credentials remain in memory and are never printed or written to disk.
"""
import base64
import getpass
import hashlib
import json
import re
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

from cryptography.fernet import Fernet, InvalidToken

SOURCE = Path.home() / "reel_work" / "ai_design_test" / "mahmoud_ai_video_keys.enc"
SCRIPT_NAME = "al-aarag-social-ai"
# Confirmed by the owner from the Cloudflare dashboard on 2026-12-31.
TARGET_ACCOUNT_ID = "b286f378165411c99ed4c05b9230f31c"
EXPECTED = ("gemini", "groq", "cohere", "cloudflare")


def stop(message):
    raise SystemExit(message)


def decrypt_bundle(path):
    if not path.is_file():
        stop(f"Bundle not found: {path}")
    lines = path.read_bytes().splitlines()
    if len(lines) != 3 or lines[0] != b"MAHMOUD-VIDEO-KEYS-V1":
        stop("Unexpected encrypted bundle format.")
    try:
        salt = base64.urlsafe_b64decode(lines[1])
        if len(salt) != 16:
            stop("Invalid bundle salt.")
        password = getpass.getpass("كلمة مرور الحزمة: ")
        key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600_000, dklen=32)
        plain = Fernet(base64.urlsafe_b64encode(key)).decrypt(lines[2])
        data = json.loads(plain)
    except InvalidToken:
        stop("فشل فك التشفير: كلمة المرور غير صحيحة أو الملف تالف.")
    except Exception as exc:
        stop(f"Bundle read failed: {type(exc).__name__}")

    providers = data.get("providers", data) if isinstance(data, dict) else None
    if not isinstance(providers, dict):
        stop("Unexpected decrypted data structure.")
    missing = [name for name in EXPECTED if not isinstance(providers.get(name), dict)]
    if missing:
        stop("Provider records missing: " + ", ".join(missing))
    return providers


def required(item, field, label):
    value = item.get(field)
    if not isinstance(value, str) or not value.strip():
        stop(f"Missing field: {label}.{field}")
    return value.strip()


def safe_api_errors(exc):
    """Extract only Cloudflare numeric error codes; never print error text or secrets."""
    try:
        payload = json.loads(exc.read().decode("utf-8", errors="replace"))
        errors = payload.get("errors", []) if isinstance(payload, dict) else []
        parts = []
        for item in errors[:4]:
            code = item.get("code", "unknown")
            # Do not expose Cloudflare error text; numeric codes are sufficient for diagnosis.


            parts.append(str(code))
        return "; ".join(parts) if parts else "Cloudflare returned no structured error details."
    except Exception:
        return "Cloudflare error response could not be parsed safely."


def cloudflare_request(url, method, headers, body=None, timeout=30, phase="request"):
    request = Request(url, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read()
            content_type = response.headers.get("Content-Type", "unknown")
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else {}
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise RuntimeError(
                    f"{phase} returned a non-JSON response "
                    f"(HTTP {response.status}; final-url={response.geturl()}; "
                    f"content-type={content_type}; bytes={len(raw)}). "
                    "Response body was suppressed."
                ) from None
            if not isinstance(payload, dict) or payload.get("success") is not True:
                errors = payload.get("errors", []) if isinstance(payload, dict) else []
                detail = "; ".join(
                    str(e.get("code", "unknown")) for e in errors[:4]
                ) or "No structured error codes."
                raise RuntimeError(
                    f"{phase} rejected (HTTP {response.status}; content-type={content_type}): {detail}"
                )
            return payload
    except HTTPError as exc:
        detail = safe_api_errors(exc)
        raise RuntimeError(f"{phase} failed (HTTP {exc.code}): {detail}") from None
    except URLError:
        raise RuntimeError(f"{phase} failed: network connection error.") from None


def install_secrets(account_id, token, values):
    base = (
        "https://api.cloudflare.com/client/v4/accounts/"
        + quote(account_id, safe="")
        + "/workers/scripts/"
        + quote(SCRIPT_NAME, safe="")
    )
    headers = {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }

    # Phase 1: read-only check. The script-download endpoint returns multipart
    # Worker content, so use the secrets-list endpoint, which returns JSON names
    # only (secret values are write-only and are never requested or displayed).
    cloudflare_request(
        base + "/secrets", "GET", headers, timeout=25,
        phase="GET secrets preflight (Workers Scripts Read / account / Worker check)"
    )

    # Phase 2: one atomic bulk request; no per-secret fallback or loop.
    secrets = {
        name: {"name": name, "type": "secret_text", "text": value}
        for name, value in values.items()
    }
    body = json.dumps({"secrets": secrets}).encode("utf-8")
    cloudflare_request(
        base + "/secrets-bulk", "PATCH", headers, body=body, timeout=45,
        phase="PATCH secrets-bulk (Workers Scripts Edit check)"
    )


def main():
    bundle = decrypt_bundle(SOURCE)
    values = {}
    mapping = {
        "gemini": "GEMINI_API_KEY",
        "groq": "GROQ_API_KEY",
        "cohere": "COHERE_API_KEY",
        "cloudflare": "CLOUDFLARE_API_TOKEN",
    }
    for provider, secret_name in mapping.items():
        values[secret_name] = required(bundle[provider], "api_key", provider)

    cloudflare = bundle["cloudflare"]
    bundle_account_id = required(cloudflare, "account_id", "cloudflare")
    if not re.fullmatch(r"[a-fA-F0-9]{32}", bundle_account_id):
        stop("Cloudflare Account ID in encrypted bundle has an unexpected format.")
    endpoint = required(cloudflare, "endpoint", "cloudflare")
    if urlsplit(endpoint).hostname != "api.cloudflare.com":
        stop("Cloudflare endpoint host does not match the expected API host.")

    cf_token = values["CLOUDFLARE_API_TOKEN"]
    if re.fullmatch(r"[a-fA-F0-9]{37}", cf_token):
        stop("Cloudflare credential looks like a Global API Key, not an API Token. No secrets were changed.")

    values["CLOUDFLARE_ACCOUNT_ID"] = TARGET_ACCOUNT_ID
    print("Validated encrypted bundle: Gemini, Groq, Cohere, Cloudflare.")
    if bundle_account_id.lower() != TARGET_ACCOUNT_ID.lower():
        print("Bundle account differs from the dashboard-confirmed target.")
        print("Using the dashboard-confirmed account ID for this Worker upload.")
        print("Note: the Cloudflare Workers AI inference credential is from the bundle; its validity for the target account is not verified by this import.")
    print("Plaintext credentials will not be displayed or written to files.")

    admin_token = getpass.getpass(
        "أدخل Cloudflare management API Token (Workers Scripts Read + Edit): "
    ).strip()
    if not admin_token:
        stop("No management token supplied; no secrets were changed.")

    try:
        install_secrets(TARGET_ACCOUNT_ID, admin_token, values)
    except Exception as exc:
        stop(f"{exc} No success was reported; inspect the phase and error above. No per-secret fallback was used.")

    print("IMPORT COMPLETE — the 5 secrets were accepted in one bulk operation.")
    print("The encrypted source file was not modified; no plaintext key file was created.")


if __name__ == "__main__":
    main()
