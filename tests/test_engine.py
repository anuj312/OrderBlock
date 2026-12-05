import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine import (Engine, Rules, buildup, choose_picks, conviction, efficiency, fixed_ladder,  # noqa: E402
                    order_blocks, plan_setup, strength, update_plan, volume_profile, vwap_series)
from kite_feed import nearest_futures, resolve_equities, rows_to_candles  # noqa: E402
from market_time import IST, bucket_start, epoch, session_open  # noqa: E402
from sectors import NIFTY50, SECTOR_OF  # noqa: E402
from store import Store  # noqa: E402

R = Rules()
DAY = date(2026, 11, 20)
T0 = epoch(session_open(DAY))


def bars(ohlc):
    return [{"t": T0 + i * 300, "o": o, "h": h, "l": l, "c": c, "v": 1000} for i, (o, h, l, c) in enumerate(ohlc)]


# a rally: opening range, pullback with a red candle, then a forceful break above the range
RALLY = bars([
    (100, 101, 99.5, 100.8), (100.8, 101.2, 100.2, 100.5), (100.5, 100.9, 100.0, 100.3),  # OR high 101.2
    (100.3, 100.6, 99.8, 100.0),   # last red candle before the move = order block
    (100.0, 101.0, 99.9, 100.9),
    (100.9, 102.5, 100.9, 102.3),  # closes above 101.2 with a gap over bar 3's high -> break
    (102.3, 102.8, 101.9, 102.6),
])


def test_efficiency_straight_vs_chop():
    assert efficiency([1, 2, 3, 4]) == pytest.approx(1.0)
    assert efficiency([1, 2, 1, 2, 1]) == 0.0


def test_strength_is_volatility_normalised_and_damps_chop():
    # same 2% move: low-ADR stock scores higher than high-ADR stock
    assert strength(100, 102, 1.0, 1.0, 0.2) > strength(100, 102, 4.0, 1.0, 0.2)
    assert strength(100, 102, 2.0, 0.1, 0.2) < strength(100, 102, 2.0, 0.2, 0.2) / 2
    assert strength(100, 98, 2.0, 1.0, 0.2) < 0


def test_buildup_classification():
    assert buildup(1, 5) == "LONG BUILD-UP"
    assert buildup(-1, 5) == "SHORT BUILD-UP"
    assert buildup(1, -5) == "SHORT COVERING"
    assert buildup(-1, -5) == "LONG UNWINDING"
    assert buildup(1, None) is None


def test_bullish_order_block_is_last_red_candle_before_break():
    obs = order_blocks(RALLY, R)
    bull = [o for o in obs if o["dir"] == "bull"]
    assert bull, obs
    ob = bull[-1]
    assert (ob["lo"], ob["hi"]) == (99.8, 100.6)
    assert ob["valid"]


def test_block_invalidated_by_close_through_far_side():
    broken = RALLY + [{"t": T0 + 7 * 300, "o": 102, "h": 102, "l": 99.0, "c": 99.5, "v": 1}]
    ob = [o for o in order_blocks(broken, R) if o["dir"] == "bull"][-1]
    assert not ob["valid"] and ob["end"] == T0 + 7 * 300


def test_no_block_without_displacement():
    weak = bars([
        (100, 101, 99.5, 100.8), (100.8, 101.2, 100.2, 100.5), (100.5, 100.9, 100.0, 100.3),
        (100.3, 100.6, 99.8, 100.0),
        (100.0, 101.25, 100.5, 101.25),  # barely closes above 101.2: no gap, < 1 average candle
    ])
    assert not [o for o in order_blocks(weak, R) if o["dir"] == "bull"]


CTX = {"adr_pct": 2.0, "prev_close": 99.0, "prev_high": 104.0, "prev_low": 98.0}
P = (104 + 98 + 99) / 3


def test_fixed_ladder_pivots_cpr_and_opening_range():
    lv = dict((n, p) for p, n in fixed_ladder(CTX, RALLY, R))
    assert lv["PDH"] == 104 and lv["PDL"] == 98 and lv["PDC"] == 99
    assert lv["P"] == pytest.approx(P)
    assert lv["TC"] == pytest.approx(101.0) and lv["BC"] == pytest.approx(2 * P - 101.0)  # CPR, TC above BC
    assert lv["R1"] == pytest.approx(2 * P - 98) and lv["S1"] == pytest.approx(2 * P - 104)
    assert lv["R2"] == pytest.approx(P + 6) and lv["S3"] == pytest.approx(98 - 2 * (104 - P))
    assert lv["ORH"] == 101.2 and lv["ORL"] == 99.5          # first three 5m bars
    assert "ORH" not in dict((n, p) for p, n in fixed_ladder(CTX, RALLY[:2], R))  # range not finished
    prices = [p for p, _ in fixed_ladder(CTX, RALLY, R)]
    assert prices == sorted(prices)


def test_ladder_folds_levels_that_are_too_close():
    names = [n for _, n in fixed_ladder({"prev_high": 101, "prev_low": 99, "prev_close": 100}, [], R)]
    assert any(set(n.split("/")) == {"P", "TC", "BC", "PDC"} for n in names)  # flat CPR, close at midpoint
    assert any(set(n.split("/")) == {"PDH", "R1"} for n in names)


def test_plan_uses_order_block_entry_and_ladder_stop_targets():
    s, why = plan_setup(fixed_ladder(CTX, RALLY, R), order_blocks(RALLY, R), "bull", 102.6, R)
    assert s and why == ""
    assert s["entry"] == "OB" and s["zone"] == [99.8, 100.6]
    assert s["z"] == pytest.approx(100.2)
    # BC (99.67) is only 0.13% under the block, so the stop moves to the next level: ORL 99.5
    assert s["stop"] == pytest.approx(99.5 * (1 - R.stop_buffer)) and s["labels"]["stop"] == "ORL"
    assert s["t1"] == pytest.approx(2 * P - 98) and s["labels"]["t1"] == "R1"
    assert s["t2"] == 104 and s["labels"]["t2"] == "PDH"
    assert s["rr"] == pytest.approx((s["t2"] - s["z"]) / (s["z"] - s["stop"]))


def test_plan_without_order_block_enters_on_nearest_level():
    s, _ = plan_setup(fixed_ladder(CTX, RALLY, R), [], "bull", 102.6, R)
    assert s["entry"] == "ORH" and s["zone"][0] == 101.2 and s["ob"] is None
    # TC (101.0) is only 0.2% under ORH, so the stop is the next level: P
    assert s["labels"]["stop"] == "P" and s["stop"] == pytest.approx(P * (1 - R.stop_buffer))
    b, _ = plan_setup(fixed_ladder(CTX, RALLY, R), [], "bear", 99.2, R)
    assert b["t1"] < 99.2 < b["stop"] and b["labels"]["t1"] == "PDC"


def test_targets_skip_levels_already_reached_today():
    ladder = fixed_ladder(CTX, RALLY, R)
    # RALLY's day high is 102.8: R1 (102.67) was already reached, so T1 moves to PDH
    s, _ = plan_setup(ladder, [], "bull", 102.6, R, day_hi=102.8, day_lo=99.5)
    assert s["t1"] == 104 and s["labels"]["t1"] == "PDH" and s["labels"]["t2"] == "R2"
    # the GLENMARK case: every level ahead was already touched today -> no plan
    s, why = plan_setup(ladder, [], "bull", 102.6, R, day_hi=109.0, day_lo=99.5)
    assert s is None and why == "targets reached today"
    b, _ = plan_setup(ladder, [], "bear", 99.2, R, day_hi=102.8, day_lo=98.9)
    assert b["t1"] < 98.9 and b["labels"]["t1"] == "PDL"  # PDC (99) was already reached


def _row(ltp=102.6):
    return {"s": "X", "side": "bull", "ltp": ltp, "date": DAY, "_ctx": CTX, "_closed": RALLY,
            "_bars": RALLY, "_obs": []}


def test_plans_only_lock_during_market_hours():
    eng = Engine(None, R)
    closed = eng._plan(_row(), T0 + 9000, lock=False)          # market closed
    assert closed["locked"] is False and closed["lockedAt"] is None and "X" not in eng._plans
    assert closed["status"] in ("OPEN", "IN ZONE")
    live = eng._plan(_row(), T0 + 3600, lock=True)              # during the session
    assert live["locked"] is True and live["lockedAt"] == T0 + 3600 and "X" in eng._plans
    after = eng._plan(_row(), T0 + 9000, lock=False)            # after the close: kept as locked
    assert after["locked"] is True and after["lockedAt"] == T0 + 3600 and after["t1"] == live["t1"]


def test_no_plan_beyond_the_ladder():
    s, why = plan_setup(fixed_ladder(CTX, RALLY, R), [], "bull", 120.0, R)
    assert s is None and why == "beyond ladder"


def test_locked_plan_levels_never_move_and_status_is_sticky():
    s, _ = plan_setup(fixed_ladder(CTX, RALLY, R), [], "bull", 102.6, R)
    s.update(lockedN=len(RALLY), hi=102.6, lo=102.6, doneN=None)
    levels = (s["stop"], s["t1"], s["t2"], tuple(s["zone"]))
    nxt = lambda c, h, l, i: {"t": T0 + i * 300, "o": c, "h": h, "l": l, "c": c, "v": 1}  # noqa: E731
    closed = RALLY + [nxt(102.9, 103.0, 102.5, 7)]
    assert update_plan(s, closed, 102.9)["status"] == "T1 HIT"
    closed += [nxt(102.0, 102.4, 101.9, 8)]
    assert update_plan(s, closed, 102.0)["status"] == "T1 HIT"   # pullback keeps T1 HIT
    closed += [nxt(100.0, 101.9, 99.9, 9)]                        # closes below the P stop
    assert update_plan(s, closed, 100.0)["status"] == "STOPPED" and s["doneN"] == len(closed)
    assert (s["stop"], s["t1"], s["t2"], tuple(s["zone"])) == levels


def test_picks_respect_sector_cap_event_risk_and_setup():
    setup = {"x": 1}
    board = [
        {"s": "A", "sec": "BANK", "side": "bull", "ev": False, "setup": setup},
        {"s": "B", "sec": "BANK", "side": "bull", "ev": False, "setup": setup},
        {"s": "C", "sec": "BANK", "side": "bull", "ev": False, "setup": setup},  # 3rd bank -> cap
        {"s": "D", "sec": "IT", "side": "bull", "ev": True, "setup": setup},     # event risk
        {"s": "E", "sec": "IT", "side": "bull", "ev": False, "setup": None, "noset": "beyond ladder"},
        {"s": "F", "sec": "AUTO", "side": "bull", "ev": False, "setup": setup},
        {"s": "G", "sec": "AUTO", "side": "bull", "ev": False, "setup": setup},
    ]
    rules = choose_picks(board, R)
    # strongest movers by rank: a stock without a plan (E, past its levels) is still picked
    assert [s for s, r in rules.items() if r.startswith("PICK")] == ["A", "B", "E"]
    assert rules["C"].endswith("sector cap")
    assert rules["D"].endswith("event risk")
    assert rules["F"].endswith("outside top 3") and rules["G"].endswith("outside top 3")


def test_conviction_bounds():
    assert 1 <= conviction(0, 0, None, None, "bull") <= 99
    assert conviction(1, 1, True, "LONG BUILD-UP", "bull") > conviction(1, 1, False, "SHORT BUILD-UP", "bull")


def test_vwap_and_profile():
    vw = vwap_series(RALLY)
    assert vw[0] == pytest.approx((101 + 99.5 + 100.8) / 3)
    vp = volume_profile(RALLY)
    assert vp["lo"] == 99.5 and vp["hi"] == 102.8 and max(b[0] for b in vp["b"]) == 1.0


def test_sectors_index_basket_is_not_a_sector():
    assert SECTOR_OF["AXISBANK"] == "BANK"
    assert SECTOR_OF["BHARTIARTL"] == "OTHERS"  # only in NIFTY_50
    assert "AXISBANK" in NIFTY50


def test_store_builds_5m_candles_from_ticks():
    st = Store()
    st.seed_candles("TCS", [])
    t = session_open(DAY)
    for i, (sec, px, vol) in enumerate([(0, 100, 10), (60, 101, 25), (240, 99, 40), (300, 102, 60)]):
        st.on_quote("TCS", t + timedelta(seconds=sec), px, cum_vol=vol)
    c = st.syms["TCS"].candles
    assert len(c) == 2
    assert (c[0]["o"], c[0]["h"], c[0]["l"], c[0]["c"]) == (100, 101, 99, 99)
    assert c[0]["v"] == 30 and c[1]["v"] == 20  # first tick only sets the volume baseline
    # pre-open tick of a new day must not wipe the current session
    st.on_quote("TCS", datetime(2026, 11, 21, 9, 5, tzinfo=IST), 105)
    assert len(st.syms["TCS"].candles) == 2


def test_bucket_start():
    assert bucket_start(datetime(2026, 11, 20, 9, 14, tzinfo=IST)) is None
    assert bucket_start(datetime(2026, 11, 20, 9, 19, 59, tzinfo=IST)) == session_open(DAY)
    assert bucket_start(datetime(2026, 11, 20, 15, 30, tzinfo=IST)) is None


def test_kite_helpers():
    ins = [
        {"tradingsymbol": "TCS", "segment": "NSE", "instrument_type": "EQ", "instrument_token": 1},
        {"tradingsymbol": "TCS-BE", "segment": "NSE", "instrument_type": "EQ", "instrument_token": 2},
        {"name": "TCS", "segment": "NFO-FUT", "instrument_type": "FUT", "instrument_token": 10, "expiry": date(2026, 11, 20)},
        {"name": "TCS", "segment": "NFO-FUT", "instrument_type": "FUT", "instrument_token": 11, "expiry": date(2026, 12, 29)},
        {"name": "TCS", "segment": "NFO-FUT", "instrument_type": "FUT", "instrument_token": 12, "expiry": date(2027, 1, 27)},
    ]
    eq, missing = resolve_equities(ins, ["TCS", "INFY"])
    assert eq == {"TCS": 1} and missing == ["INFY"]
    assert nearest_futures(ins, ["TCS"], date(2026, 11, 20)) == {"TCS": 11}  # skips expiry day
    c = rows_to_candles([{"date": datetime(2026, 11, 20, 9, 15), "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 9}])
    assert c[0]["t"] == T0 and c[0]["v"] == 9
