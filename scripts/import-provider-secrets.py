#!/usr/bin/env python3
"""Import encrypted provider credentials directly into Cloudflare Worker Secrets.

The encrypted source bundle and all plaintext credentials stay on this device.
No secret values are printed or written to disk.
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
    }

    # The preflight GET and bulk PATCH have distinct read/write permission needs.
    request = Request(base, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=25) as response:
            payload = json.loads(response.read().decode("utf-8"))
            if response.status >= 300 or payload.get("success") is False:
                raise RuntimeError("Cloudflare Worker preflight failed.")
    except HTTPError as exc:
        raise PermissionError(f"preflight:{exc.code}") from None
    except URLError:
        raise ConnectionError("Cloudflare preflight network request failed.") from None

    # Cloudflare bulk secret patch creates one version with all changes included.
    secrets = {
        name: {"name": name, "type": "secret_text", "text": value}
        for name, value in values.items()
    }
    request = Request(
        base + "/secrets-bulk",
        data=json.dumps({"secrets": secrets}).encode(),
        headers=headers,
        method="PATCH",
    )
    try:
        with urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
            if response.status >= 300 or payload.get("success") is not True:
                raise RuntimeError("Cloudflare rejected the bulk secret update.")
    except HTTPError as exc:
        raise PermissionError(f"bulk_update:{exc.code}") from None
    except URLError:
        raise ConnectionError("Cloudflare bulk secret request failed.") from None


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
    account_id = required(cloudflare, "account_id", "cloudflare")
    if not re.fullmatch(r"[a-fA-F0-9]{32}", account_id):
        stop("Cloudflare Account ID format is unexpected.")
    endpoint = required(cloudflare, "endpoint", "cloudflare")
    if urlsplit(endpoint).hostname != "api.cloudflare.com":
        stop("Cloudflare endpoint host does not match the expected API host.")

    cf_token = values["CLOUDFLARE_API_TOKEN"]
    if re.fullmatch(r"[a-fA-F0-9]{37}", cf_token):
        stop("Cloudflare credential looks like a Global API Key, not an API Token. Obtain a Workers AI API Token before importing.")

    values["CLOUDFLARE_ACCOUNT_ID"] = account_id
    print("Validated encrypted bundle: Gemini, Groq, Cohere, Cloudflare.")
    print("Plaintext credentials will not be displayed or written to files.")
    print("The management token must have Workers Scripts Read and Workers Scripts Write on this account.")
    # The provider inference token is NOT a Worker-management credential.
    # Always request a separate, least-privilege token before making any writes.
    admin_token = getpass.getpass(
        "أدخل Cloudflare management API Token بصلاحية Workers Scripts Read + Write: "
    ).strip()
    if not admin_token:
        stop("No management token supplied; no secrets were changed.")

    try:
        install_secrets(account_id, admin_token, values)
    except PermissionError as exc:
        stage, _, status = str(exc).partition(":")
        if stage == "preflight":
            stop(f"Cloudflare Worker preflight rejected (HTTP {status}); verify Workers Scripts Read and the account/Worker scope. No secrets were changed.")
        stop(f"Cloudflare bulk secret update rejected (HTTP {status}); verify Workers Scripts Write and the account/Worker scope. No partial per-secret loop was used.")
    except Exception as exc:
        stop(f"Cloudflare preflight or bulk import failed: {type(exc).__name__}.")

    print("IMPORT COMPLETE — all 5 Worker Secrets submitted in one bulk operation.")
    print("The source .enc file was not modified; no plaintext key file was created.")


if __name__ == "__main__":
    main()
