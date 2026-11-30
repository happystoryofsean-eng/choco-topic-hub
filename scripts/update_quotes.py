#!/usr/bin/env python3
"""관심종목 시세를 모아 quotes.json을 만든다 (미장 4 · 국장 11).

브라우저에서는 Yahoo Finance·네이버 증권 API가 CORS로 막혀 있어, 이 스크립트를
GitHub Actions가 주기적으로 돌려 quotes.json을 저장소에 커밋한다. 웹앱의 새로고침
버튼은 quotes.json?t=... 로 캐시를 우회해 다시 읽는다.

사용:
  python3 scripts/update_quotes.py                # quotes.json 갱신
  python3 scripts/update_quotes.py --dry-run      # 파일 쓰지 않고 결과만 출력
  python3 scripts/update_quotes.py --out /tmp/q.json

외부 의존성 없음(표준 라이브러리만).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")
ET = ZoneInfo("America/New_York")
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

WATCHLIST = [
    # 미장
    {"symbol": "SOXL", "market": "us", "name": "SOXL"},
    {"symbol": "IMVT", "market": "us", "name": "이뮤노반트"},
    {"symbol": "KORU", "market": "us", "name": "KORU"},
    {"symbol": "TQQQ", "market": "us", "name": "TQQQ"},
    # 국장 (KRX 종목코드: KOSPI .KS / KOSDAQ .KQ)
    {"symbol": "368600.KQ", "market": "kr", "name": "아이씨에이치"},
    {"symbol": "009420.KS", "market": "kr", "name": "한올바이오파마"},
    {"symbol": "298830.KQ", "market": "kr", "name": "슈어소프트테크"},
    {"symbol": "204320.KS", "market": "kr", "name": "HL만도"},
    {"symbol": "195940.KQ", "market": "kr", "name": "HK이노엔"},
    {"symbol": "259630.KQ", "market": "kr", "name": "엠플러스"},
    {"symbol": "247540.KQ", "market": "kr", "name": "에코프로비엠"},
    {"symbol": "090460.KS", "market": "kr", "name": "비에이치"},
    {"symbol": "089030.KQ", "market": "kr", "name": "테크윙"},
    {"symbol": "000660.KS", "market": "kr", "name": "SK하이닉스"},
    {"symbol": "005930.KS", "market": "kr", "name": "삼성전자"},
]


def http_json(url: str, timeout: int = 15) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))


def fetch_yahoo_batch(symbols: list[str]) -> dict[str, dict]:
    """Yahoo spark API로 한 번에 여러 종목을 받아온다(요청 수를 줄여 429를 피한다)."""
    out: dict[str, dict] = {}
    query = ",".join(urllib.parse.quote(s, safe="") for s in symbols)
    for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
        url = f"https://{host}/v8/finance/spark?symbols={query}&range=1d&interval=1d"
        try:
            data = http_json(url)
        except Exception as exc:  # noqa: BLE001
            print(f"  ! yahoo spark 실패({host}): {exc}", file=sys.stderr)
            continue
        for symbol, row in (data or {}).items():
            try:
                price = row.get("fulldayPrice")
                if price is None:
                    price = (row.get("close") or [None])[-1]
                if price is None:
                    continue
                prev = row.get("chartPreviousClose")
                change = row.get("fulldayChange")
                pct = row.get("fulldayChangePercent")
                if change is None and prev:
                    change = round(price - prev, 4)
                if pct is None and prev:
                    pct = round((price - prev) / prev * 100, 4)
                stamps = row.get("timestamp") or []
                out[symbol] = {
                    "price": price,
                    "prevClose": prev,
                    "change": change,
                    "pct": pct,
                    "ts": stamps[-1] if stamps else None,
                    "source": "yahoo",
                }
            except Exception:  # noqa: BLE001
                continue
        if out:
            return out
    return out


def fetch_yahoo(symbol: str) -> dict | None:
    """Yahoo Finance chart API(단일 종목). 미장·국장(KRX) 모두 지원."""
    quoted = urllib.parse.quote(symbol, safe="")
    last_error = None
    for host in ("query1.finance.yahoo.com", "query2.finance.yahoo.com"):
        url = f"https://{host}/v8/finance/chart/{quoted}?range=1d&interval=1d"
        for attempt in range(2):
            try:
                data = http_json(url)
                result = (data.get("chart") or {}).get("result") or []
                if not result:
                    raise ValueError("빈 결과")
                meta = result[0].get("meta") or {}
                price = meta.get("regularMarketPrice")
                prev = meta.get("chartPreviousClose")
                if price is None:
                    raise ValueError("현재가 없음")
                change = meta.get("fulldayChange")
                pct = meta.get("regularMarketChangePercent")
                if change is None and prev not in (None, 0):
                    change = round(price - prev, 4)
                if pct is None and prev not in (None, 0):
                    pct = round((price - prev) / prev * 100, 4)
                return {
                    "price": price,
                    "prevClose": prev,
                    "change": change,
                    "pct": pct,
                    "currency": meta.get("currency"),
                    "exchange": meta.get("fullExchangeName") or meta.get("exchangeName"),
                    "ts": meta.get("regularMarketTime"),
                    "source": "yahoo",
                }
            except Exception as exc:  # noqa: BLE001 - 재시도 후 다음 경로로
                last_error = exc
                time.sleep(1.2)
    print(f"  ! yahoo 실패 {symbol}: {last_error}", file=sys.stderr)
    return None


def fetch_naver(symbol: str) -> dict | None:
    """국장 대체 경로: 네이버 증권 기본 정보(서버에서 직접 호출)."""
    code = symbol.split(".")[0]
    try:
        data = http_json(f"https://m.stock.naver.com/api/stock/{code}/basic")
        price = int(str(data.get("closePrice", "")).replace(",", ""))
        raw_change = str(data.get("compareToPreviousClosePrice", "0")).replace(",", "").strip()
        change = int(raw_change) if raw_change not in ("", "-") else 0
        raw_pct = str(data.get("fluctuationsRatio", "0")).replace(",", "").strip()
        pct = float(raw_pct) if raw_pct not in ("", "-") else 0.0
        prev = price - change if change is not None else None
        traded = data.get("localTradedAt")
        ts = None
        if traded:
            try:
                ts = int(datetime.fromisoformat(traded).timestamp())
            except ValueError:
                ts = None
        return {
            "price": price,
            "prevClose": prev,
            "change": change,
            "pct": pct,
            "currency": "KRW",
            "exchange": "KRX",
            "ts": ts,
            "source": "naver",
        }
    except Exception as exc:  # noqa: BLE001
        print(f"  ! naver 실패 {symbol}: {exc}", file=sys.stderr)
        return None


def fetch_nasdaq(symbol: str) -> dict | None:
    """미장 대체 경로: api.nasdaq.com (ETF는 assetclass=etf, 개별주는 stocks)."""
    for asset in ("etf", "stocks"):
        try:
            data = http_json(f"https://api.nasdaq.com/api/quote/{urllib.parse.quote(symbol)}/info?assetclass={asset}")
            primary = ((data.get("data") or {}).get("primaryData") or {})
            price = float(str(primary.get("lastSalePrice", "")).replace("$", "").replace(",", ""))
            change = float(str(primary.get("netChange", "0")).replace(",", "").replace("+", ""))
            pct = float(str(primary.get("percentageChange", "0")).replace("%", "").replace(",", "").replace("+", ""))
            prev = round(price - change, 4)
            return {
                "price": price,
                "prevClose": prev,
                "change": change,
                "pct": pct,
                "currency": "USD",
                "exchange": "NASDAQ",
                "ts": int(datetime.now(timezone.utc).timestamp()),
                "source": "nasdaq",
            }
        except Exception as exc:  # noqa: BLE001
            print(f"  ! nasdaq({asset}) 실패 {symbol}: {exc}", file=sys.stderr)
    return None


def fetch_quote(item: dict, batch: dict[str, dict]) -> dict | None:
    quote = batch.get(item["symbol"])
    if quote is None:
        quote = fetch_yahoo(item["symbol"])
    if quote is None:
        quote = fetch_naver(item["symbol"]) if item["market"] == "kr" else fetch_nasdaq(item["symbol"])
    if quote is None:
        return None
    quote = dict(quote)
    quote["name"] = item["name"]
    quote["market"] = item["market"]
    quote.setdefault("currency", "KRW" if item["market"] == "kr" else "USD")
    if not quote.get("currency"):
        quote["currency"] = "KRW" if item["market"] == "kr" else "USD"
    return quote


def session_label(market: str, now: datetime) -> str:
    if market == "kr":
        local = now.astimezone(KST)
        if local.weekday() >= 5:
            return "주말 휴장"
        minutes = local.hour * 60 + local.minute
        if 9 * 60 <= minutes < 15 * 60 + 30:
            return "정규장 중"
        if minutes < 9 * 60:
            return "장 개시 전"
        return "장 마감"
    local = now.astimezone(ET)
    if local.weekday() >= 5:
        return "주말 휴장"
    minutes = local.hour * 60 + local.minute
    if 9 * 60 + 30 <= minutes < 16 * 60:
        return "정규장 중"
    if 4 * 60 <= minutes < 9 * 60 + 30:
        return "프리마켓"
    if 16 * 60 <= minutes < 20 * 60:
        return "애프터마켓"
    return "장 마감"


def build() -> dict:
    now = datetime.now(timezone.utc)
    quotes: dict[str, dict] = {}
    batch = fetch_yahoo_batch([i["symbol"] for i in WATCHLIST])
    print(f"- spark 일괄 {len(batch)}/{len(WATCHLIST)} 종목", file=sys.stderr)
    for item in WATCHLIST:
        if item["symbol"] not in batch:
            print(f"- 개별 조회 {item['symbol']} ({item['name']}) ...", file=sys.stderr)
        quote = fetch_quote(item, batch)
        if quote:
            quotes[item["symbol"]] = quote
        time.sleep(0.3)
    kst = now.astimezone(KST)
    return {
        "updated": kst.isoformat(timespec="seconds"),
        "updatedKst": f"{kst.month}월 {kst.day}일 {kst.hour:02d}:{kst.minute:02d}",
        "generatedAt": int(now.timestamp()),
        "sessions": {
            "us": session_label("us", now),
            "kr": session_label("kr", now),
        },
        "quotes": quotes,
    }


def quote_signature(payload: dict) -> dict:
    sig = {}
    for symbol, q in (payload.get("quotes") or {}).items():
        sig[symbol] = (q.get("price"), q.get("pct"))
    return sig


def main() -> None:
    parser = argparse.ArgumentParser(description="관심종목 시세 갱신(quotes.json)")
    parser.add_argument("--out", default="quotes.json", help="출력 경로(기본 quotes.json)")
    parser.add_argument("--dry-run", action="store_true", help="파일을 쓰지 않고 결과만 출력")
    parser.add_argument("--only-if-changed", action="store_true",
                        help="기존 quotes.json과 값이 같으면 파일을 그대로 두고 종료(불필요한 커밋 방지)")
    args = parser.parse_args()

    payload = build()
    missing = [i["symbol"] for i in WATCHLIST if i["symbol"] not in payload["quotes"]]
    text = json.dumps(payload, ensure_ascii=False, indent=2)

    if args.dry_run:
        print(text)
    else:
        if args.only_if_changed:
            try:
                with open(args.out, "r", encoding="utf-8") as fh:
                    previous = json.load(fh)
                if (not missing and len(previous.get("quotes") or {}) == len(WATCHLIST)
                        and quote_signature(previous) == quote_signature(payload)):
                    print(f"= 변동 없음: {args.out} 그대로 둡니다 ({payload['updatedKst']})")
                    return
            except FileNotFoundError:
                pass
            except Exception as exc:  # noqa: BLE001
                print(f"  ! 기존 파일 비교 실패: {exc}", file=sys.stderr)
        with open(args.out + ".tmp", "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
        import os
        os.replace(args.out + ".tmp", args.out)
        print(f"✅ {args.out}: {len(payload['quotes'])}/{len(WATCHLIST)} 종목 갱신 ({payload['updatedKst']})")
    if missing:
        print(f"⚠️ 시세를 못 받은 종목: {', '.join(missing)}", file=sys.stderr)
        if len(missing) == len(WATCHLIST):
            sys.exit(1)


if __name__ == "__main__":
    main()
