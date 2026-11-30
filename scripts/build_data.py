#!/usr/bin/env python3
"""초코 아침 브리핑 — 암호화 데이터 도구 (data.enc.json)

브리핑 평문 JSON을 앱이 읽는 AES-256-GCM 봉투 형식으로 암호화하거나, 반대로 풀어서 확인한다.
패스코드는 스크립트에 하드코딩하지 않고 --passcode 인자나 CHOCO_HUB_PASSCODE 환경변수로 받는다.

사용 예:
  # 매일 아침 브리핑 JSON을 만들어 저장소에 반영
  python3 scripts/build_data.py encrypt --in /tmp/brief.json --out data.enc.json
  git -C . add data.enc.json && git commit -m "brief: 2026-12-01" && git push

  # 저장소에 올라간 암호문이 제대로 열리는지 확인(내용 요약 출력)
  python3 scripts/build_data.py verify --in data.enc.json

  # 복호화해서 평문으로 뽑기(로컬 확인용, 커밋 금지)
  python3 scripts/build_data.py decrypt --in data.enc.json --out /tmp/plain.json

패스코드 전달:
  CHOCO_HUB_PASSCODE='...' python3 scripts/build_data.py encrypt --in brief.json
  python3 scripts/build_data.py encrypt --in brief.json --passcode '...'

봉투 형식(앱 app.js의 decryptEnvelope와 동일):
  {"v":1,"alg":"AES-GCM-256",
   "kdf":{"name":"PBKDF2","hash":"SHA-256","iterations":310000,"salt":"<b64>"},
   "cipher":{"name":"AES-GCM","iv":"<b64>"},
   "data":"<b64>"}
"""
from __future__ import annotations

import argparse
import base64
import getpass
import json
import os
import sys

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ITERATIONS = 310_000
ENV_PASSCODE = "CHOCO_HUB_PASSCODE"


def b64e(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def b64d(text: str) -> bytes:
    return base64.b64decode(text)


def resolve_passcode(arg: str | None) -> str:
    passcode = arg or os.environ.get(ENV_PASSCODE, "")
    if passcode:
        return passcode
    if sys.stdin.isatty():
        passcode = getpass.getpass("패스코드: ")
        if passcode:
            return passcode
    sys.exit(
        f"패스코드가 없습니다. --passcode 로 넘기거나 {ENV_PASSCODE} 환경변수를 설정하세요."
    )


def derive_key(passcode: str, salt: bytes, iterations: int = ITERATIONS) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    return kdf.derive(passcode.encode("utf-8"))


def encrypt_payload(payload: dict, passcode: str) -> dict:
    plaintext = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    salt = os.urandom(16)
    iv = os.urandom(12)
    key = derive_key(passcode, salt)
    ciphertext = AESGCM(key).encrypt(iv, plaintext, None)
    return {
        "v": 1,
        "alg": "AES-GCM-256",
        "kdf": {
            "name": "PBKDF2",
            "hash": "SHA-256",
            "iterations": ITERATIONS,
            "salt": b64e(salt),
        },
        "cipher": {"name": "AES-GCM", "iv": b64e(iv)},
        "data": b64e(ciphertext),
    }


def decrypt_envelope(envelope: dict, passcode: str) -> dict:
    try:
        kdf = envelope["kdf"]
        salt = b64d(kdf["salt"])
        iv = b64d(envelope["cipher"]["iv"])
        data = b64d(envelope["data"])
    except (KeyError, TypeError) as exc:
        raise SystemExit(f"봉투 형식을 읽을 수 없습니다: {exc}") from exc
    key = derive_key(passcode, salt, int(kdf.get("iterations", ITERATIONS)))
    try:
        plaintext = AESGCM(key).decrypt(iv, data, None)
    except Exception as exc:  # noqa: BLE001 - 복호화 실패는 패스코드 불일치가 대부분
        raise SystemExit("복호화에 실패했습니다(패스코드가 다르거나 파일이 손상됨).") from exc
    return json.loads(plaintext.decode("utf-8"))


def read_json(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path: str, payload: dict) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, path)


def summarize(payload: dict) -> str:
    today = payload.get("today", {}) or {}
    market = payload.get("market", {}) or {}
    econ = payload.get("econ", {}) or {}
    watch = payload.get("watchlist", {}) or {}
    lines = [
        f"updated   : {payload.get('updated', '—')}",
        f"headline  : {(payload.get('headline') or {}).get('title', '—')}",
        f"picks     : {len(today.get('picks') or [])}개",
        f"calendar  : {len((today.get('calendar') or {}).get('events') or [])}건 "
        f"({(today.get('calendar') or {}).get('syncedAt', '—')})",
        f"미장 카드 : {len(market.get('news') or [])}장 / 이슈 카드: {len(econ.get('news') or [])}장",
        f"관심종목  : 미장 {len(watch.get('us') or [])} · 국장 {len(watch.get('kr') or [])}",
    ]
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="초코 아침 브리핑 데이터 암호화/복호화 도구")
    parser.add_argument("command", choices=["encrypt", "decrypt", "verify"])
    parser.add_argument("--in", dest="src", required=True, help="입력 파일 경로")
    parser.add_argument("--out", dest="dst", help="출력 파일 경로(encrypt/decrypt)")
    parser.add_argument("--passcode", help=f"패스코드 (없으면 ${ENV_PASSCODE} 또는 대화형 입력)")
    parser.add_argument("--pretty", action="store_true", help="stdout으로 결과 출력")
    args = parser.parse_args()

    passcode = resolve_passcode(args.passcode)

    if args.command == "encrypt":
        payload = read_json(args.src)
        envelope = encrypt_payload(payload, passcode)
        dst = args.dst or "data.enc.json"
        write_json(dst, envelope)
        # 방금 만든 파일을 같은 패스코드로 다시 열어 확인한다.
        check = decrypt_envelope(read_json(dst), passcode)
        if check != payload:
            sys.exit("암호화 검증 실패: 복호화 결과가 원본과 다릅니다.")
        print(f"✅ {dst} 생성 완료 (AES-256-GCM, PBKDF2-SHA256 {ITERATIONS:,}회)")
        print(summarize(payload))
        return

    if args.command == "decrypt":
        payload = decrypt_envelope(read_json(args.src), passcode)
        if args.dst:
            write_json(args.dst, payload)
            print(f"✅ {args.dst} 로 복호화했습니다. (저장소에 커밋하지 마세요)")
        if args.pretty or not args.dst:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    payload = decrypt_envelope(read_json(args.src), passcode)
    print("✅ 복호화 성공")
    print(summarize(payload))


if __name__ == "__main__":
    main()
