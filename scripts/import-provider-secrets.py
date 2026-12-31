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
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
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


def put_secret(account_id, token, name, value):
    url = (
        "https://api.cloudflare.com/client/v4/accounts/"
        + quote(account_id, safe="")
        + "/workers/scripts/"
        + quote(SCRIPT_NAME, safe="")
        + "/secrets"
    )
    body = json.dumps({"name": name, "type": "secret_text", "text": value}).encode()
    request = Request(
        url,
        data=body,
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
        },
        method="PUT",
    )
    try:
        with urlopen(request, timeout=25) as response:
            payload = json.loads(response.read().decode("utf-8"))
            if response.status >= 300 or payload.get("success") is False:
                raise RuntimeError("Cloudflare rejected the secret write.")
    except HTTPError as exc:
        raise PermissionError(exc.code) from None
    except URLError:
        raise ConnectionError("Cloudflare network request failed.") from None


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
    from urllib.parse import urlsplit
    if urlsplit(endpoint).hostname != "api.cloudflare.com":
        stop("Cloudflare endpoint host does not match the expected API host.")

    cf_token = values["CLOUDFLARE_API_TOKEN"]
    if re.fullmatch(r"[a-fA-F0-9]{37}", cf_token):
        stop("Cloudflare credential looks like a Global API Key, not an API Token. Obtain a Workers AI API Token before importing.")

    values["CLOUDFLARE_ACCOUNT_ID"] = account_id
    print("Validated encrypted bundle: Gemini, Groq, Cohere, Cloudflare.")
    print("Plaintext credentials will not be displayed or written to files.")
    admin_token = cf_token
    first_name = next(iter(values))
    try:
        put_secret(account_id, admin_token, first_name, values[first_name])
    except PermissionError as exc:
        if exc.args and exc.args[0] == 403:
            print("The bundled Cloudflare token cannot manage Worker Secrets.")
        elif exc.args and exc.args[0] == 401:
            print("The bundled Cloudflare token cannot authenticate as a Worker management token.")
        else:
            stop(f"Cloudflare secret import failed (HTTP {exc.args[0] if exc.args else 'unknown'}).")
        admin_token = getpass.getpass(
            "أدخل Cloudflare management API Token بصلاحية Workers Scripts: Edit: "
        ).strip()
        if not admin_token:
            stop("No management token supplied.")
        try:
            put_secret(account_id, admin_token, first_name, values[first_name])
        except PermissionError as retry:
            stop(f"Management token rejected (HTTP {retry.args[0] if retry.args else 'unknown'}).")
    except Exception as exc:
        stop(f"Cloudflare import failed: {type(exc).__name__}")

    print("Installed 1/5 secrets.")
    for name, value in list(values.items())[1:]:
        try:
            put_secret(account_id, admin_token, name, value)
        except PermissionError as exc:
            stop(f"Stopped at {name}: Cloudflare returned HTTP {exc.args[0] if exc.args else 'unknown'}.")
        except Exception as exc:
            stop(f"Stopped at {name}: {type(exc).__name__}.")
        print(f"Installed secret: {name}")

    print("IMPORT COMPLETE — 5 Worker Secrets installed.")
    print("The source .enc file was not modified; no plaintext key file was created.")


if __name__ == "__main__":
    main()
