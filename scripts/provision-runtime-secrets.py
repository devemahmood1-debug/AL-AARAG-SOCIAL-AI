#!/usr/bin/env python3
"""Generate and install runtime-only secrets without writing plaintext credentials."""
import base64
import getpass
import hashlib
import json
import os
import secrets
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from cryptography.fernet import Fernet, InvalidToken

ACCOUNT_ID = "b286f378165411c99ed4c05b9230f31c"
SCRIPT_NAME = "al-aarag-social-ai"
WORKER_URL = "https://al-aarag-social-ai.deve-mahmood1.workers.dev"
API_BASE = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/workers/scripts/{quote(SCRIPT_NAME, safe='')}"
VAULT = Path.home() / ".al-aarag-social-ai-runtime.enc"
HEADER = b"AL-AARAG-SOCIAL-AI-RUNTIME-V1"
REQUIRED = ("BOOTSTRAP_CODE", "ADMIN_TOKEN", "WEBHOOK_MASTER_SECRET")


def stop(message):
    raise SystemExit(message)


def derive_key(password, salt):
    return base64.urlsafe_b64encode(
        hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000, dklen=32)
    )


def save_vault(values, password):
    salt = secrets.token_bytes(16)
    token = Fernet(derive_key(password, salt)).encrypt(
        json.dumps(values, separators=(",", ":")).encode("utf-8")
    )
    payload = b"\n".join((HEADER, base64.urlsafe_b64encode(salt), token)) + b"\n"
    VAULT.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=".aarag-runtime-", dir=str(VAULT.parent))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, VAULT)
        os.chmod(VAULT, 0o600)
    finally:
        try:
            os.unlink(temp_name)
        except FileNotFoundError:
            pass


def load_or_create_vault():
    if VAULT.exists():
        lines = VAULT.read_bytes().splitlines()
        if len(lines) != 3 or lines[0] != HEADER:
            stop("Runtime vault format is invalid; no secrets were changed.")
        password = getpass.getpass("كلمة مرور خزنة أسرار التشغيل: ")
        try:
            salt = base64.urlsafe_b64decode(lines[1])
            values = json.loads(Fernet(derive_key(password, salt)).decrypt(lines[2]))
        except (InvalidToken, ValueError, json.JSONDecodeError):
            stop("تعذر فتح خزنة أسرار التشغيل. كلمة المرور غير صحيحة أو الملف تالف.")
        if not isinstance(values, dict) or any(not isinstance(values.get(k), str) or len(values[k]) < 32 for k in REQUIRED):
            stop("Runtime vault does not contain all required secrets.")
        return values

    password = getpass.getpass("أنشئ كلمة مرور لخزنة أسرار التشغيل (12 محرفاً على الأقل): ")
    if len(password) < 12:
        stop("Vault password must contain at least 12 characters.")
    confirm = getpass.getpass("أعد كلمة مرور الخزنة: ")
    if password != confirm:
        stop("كلمتا المرور غير متطابقتين.")
    values = {
        "BOOTSTRAP_CODE": secrets.token_urlsafe(48),
        "ADMIN_TOKEN": secrets.token_urlsafe(48),
        "WEBHOOK_MASTER_SECRET": secrets.token_urlsafe(48),
    }
    save_vault(values, password)
    return values


def api_request(path, method, token, payload=None):
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/json",
    }
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode("utf-8")
    request = Request("https://api.cloudflare.com/client/v4" + path, data=body, headers=headers, method=method)
    try:
        with urlopen(request, timeout=35) as response:
            raw = response.read()
            result = json.loads(raw.decode("utf-8")) if raw else {}
    except HTTPError as exc:
        # Never print the response body: it may contain account metadata.
        stop(f"Cloudflare {method} failed (HTTP {exc.code}); verify Workers Scripts Read + Edit and account scope.")
    except (URLError, TimeoutError):
        stop(f"Cloudflare {method} failed due to a network error.")
    except (UnicodeDecodeError, json.JSONDecodeError):
        stop(f"Cloudflare {method} returned an unexpected non-JSON response.")
    if not isinstance(result, dict) or result.get("success") is not True:
        errors = result.get("errors", []) if isinstance(result, dict) else []
        codes = ", ".join(str(item.get("code", "unknown")) for item in errors[:3])
        stop(f"Cloudflare {method} rejected the request (error codes: {codes or 'unavailable'}).")
    return result


def verify_worker():
    expected = [
        {"id": "abu-ahmad", "name": "أبو أحمد", "provider": "gemini"},
        {"id": "abu-tahseen", "name": "أبو تحسين", "provider": "groq"},
        {"id": "abu-janti", "name": "أبو جانتي", "provider": "cloudflare"},
        {"id": "abu-diab", "name": "أبو دياب", "provider": "cohere"},
    ]
    try:
        with urlopen(WORKER_URL + "/", timeout=20) as response:
            root = json.loads(response.read().decode("utf-8"))
        with urlopen(WORKER_URL + "/health", timeout=20) as response:
            health = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, UnicodeDecodeError, json.JSONDecodeError):
        stop("Deployed Worker health check failed; no runtime secrets were uploaded.")
    if root.get("agents") != expected:
        stop("Deployed Worker agent identity check failed; no runtime secrets were uploaded.")
    if health.get("ok") is not True or health.get("database") != "reachable" or health.get("queue") != "bound":
        stop("Worker, D1, or Queue health check failed; no runtime secrets were uploaded.")
    print("WORKER VERIFIED — identities, D1, and Queue are responding.")


def main():
    values = load_or_create_vault()
    print("Runtime secrets are held in an encrypted local vault; no plaintext secret file is created.")
    verify_worker()
    management_token = getpass.getpass("Cloudflare Management API Token (Workers Scripts Read + Edit): ").strip()
    if not management_token:
        stop("No management token supplied.")

    # Read-only preflight; this endpoint returns secret names, never values.
    api_request(f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/secrets", "GET", management_token)

    payload = {
        "secrets": {
            name: {"name": name, "type": "secret_text", "text": value}
            for name, value in values.items()
        }
    }
    api_request(f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/secrets-bulk", "PATCH", management_token, payload)

    verified = api_request(f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/secrets", "GET", management_token)
    listed = verified.get("result") or []
    names = {item.get("name") for item in listed if isinstance(item, dict)}
    missing = set(REQUIRED) - names
    if missing:
        stop("Bulk update was accepted but metadata verification is missing required secret names: " + ", ".join(sorted(missing)))

    print("RUNTIME SECRETS VERIFIED — all three names are registered.")
    request = Request(
        WORKER_URL + "/admin/register-webhooks",
        data=b"",
        headers={"Authorization": "Bearer " + values["ADMIN_TOKEN"]},
        method="POST",
    )
    webhook_ok = False
    try:
        with urlopen(request, timeout=35) as response:
            body = json.loads(response.read().decode("utf-8"))
            webhook_ok = response.status == 200 and body.get("ok") is True
            if webhook_ok:
                print("TELEGRAM WEBHOOK REGISTRATION:")
                for item in body.get("webhooks", []):
                    print(f"- {item.get('agent', 'agent')}: {'OK' if item.get('webhook') is True else 'FAILED'}")
            else:
                print("Webhook registration did not complete. Re-run this script to retry safely.")
    except (HTTPError, URLError, TimeoutError, UnicodeDecodeError, json.JSONDecodeError):
        print("Webhook registration request failed. Re-run this script to retry safely.")

    print("\nBOOTSTRAP_CODE (use once in a private chat with one bot):")
    print(values["BOOTSTRAP_CODE"])
    print("\nADMIN_TOKEN and WEBHOOK_MASTER_SECRET were not displayed.")
    print("Encrypted runtime vault:", VAULT)
    if not webhook_ok:
        print("The three secrets were uploaded and verified; webhook registration remains pending.")
        sys.exit(2)


if __name__ == "__main__":
    main()
