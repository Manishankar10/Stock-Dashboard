import math

def calculate_iwrider(candles, times, closes, n):
    """
    IWRider 2.0 (InvestmentWorks Community by Ayyamuthu)
    - Moving Averages: Fast EMA 20, Mid EMA 50, Slow EMA 200
    - Stan Weinstein 4-Stage Analysis (Accumulation, Markup, Distribution, Markdown)
    - Signals:
        B: Buy (Stage 2 Breakout)
        A: Add (Pyramiding in Stage 2)
        C: Consolidation
        RS: Reduce / Caution (Below EMA 20)
        HS: Half Sell (Below EMA 50)
        E: Full Exit (Below EMA 200)
    - Current Stage & Duration Table Widget
    """
    if n < 5:
        return {
            'current_stage': 'Stage 1: Accumulation',
            'current_stage_num': 1,
            'duration': 1,
            'stage_color': '#64748b',
            'markers': [],
            'ema20': [],
            'ema50': [],
            'ema200': []
        }

    # Robust EMA generator
    def get_ema_series(period):
        eff_period = min(period, max(2, n // 2))
        k = 2.0 / (eff_period + 1)
        ema = [0.0] * n
        init_val = sum(closes[:eff_period]) / float(eff_period)
        ema[eff_period - 1] = init_val
        for j in range(eff_period, n):
            ema[j] = (closes[j] * k) + (ema[j - 1] * (1.0 - k))
        for j in range(eff_period - 1):
            ema[j] = ema[eff_period - 1]
        return ema

    ema20_vals = get_ema_series(20)
    ema50_vals = get_ema_series(50)
    ema200_vals = get_ema_series(200 if n >= 60 else min(50, n))

    # Lightweight Charts series data
    ema20_series = [{'time': times[i], 'value': round(ema20_vals[i], 2)} for i in range(n) if i >= min(19, n-1)]
    ema50_series = [{'time': times[i], 'value': round(ema50_vals[i], 2)} for i in range(n) if i >= min(49, n-1)]
    ema200_series = [{'time': times[i], 'value': round(ema200_vals[i], 2)} for i in range(n) if i >= min(199, n-1)]

    stages = [1] * n
    stage_names = ["Stage 1: Accumulation"] * n

    for i in range(n):
        c = closes[i]
        e20 = ema20_vals[i]
        e50 = ema50_vals[i]
        e200 = ema200_vals[i]
        prev_st = stages[i-1] if i > 0 else 1
        
        slope50 = (e50 - ema50_vals[max(0, i-3)])

        # Stage 2: Advancing / Markup (Strong uptrend)
        is_markup = (c > e50 and e20 >= e50 and (c > e200 or e50 >= e200 * 0.97) and slope50 >= -0.01)

        # Stage 4: Declining / Markdown (Downtrend)
        is_markdown = (c < e50 and e20 <= e50 and (c < e200 or e50 < e200) and slope50 <= 0.01)

        if is_markup:
            stages[i] = 2
            stage_names[i] = "Stage 2: Markup"
        elif is_markdown:
            stages[i] = 4
            stage_names[i] = "Stage 4: Markdown"
        else:
            if prev_st == 2 or prev_st == 3:
                if c < e200 and e50 < e200:
                    stages[i] = 4
                    stage_names[i] = "Stage 4: Markdown"
                else:
                    stages[i] = 3
                    stage_names[i] = "Stage 3: Distribution"
            else:
                if c > e50 and e20 > e50:
                    stages[i] = 2
                    stage_names[i] = "Stage 2: Markup"
                else:
                    stages[i] = 1
                    stage_names[i] = "Stage 1: Accumulation"

    curr_stage_num = stages[-1]
    curr_stage_name = stage_names[-1]

    stage_start_idx = n - 1
    while stage_start_idx > 0 and stages[stage_start_idx - 1] == curr_stage_num:
        stage_start_idx -= 1

    import datetime
    def parse_dt(t):
        if isinstance(t, str):
            try: return datetime.datetime.strptime(t[:10], '%Y-%m-%d').date()
            except Exception: return None
        elif isinstance(t, (int, float)):
            try: return datetime.datetime.fromtimestamp(t).date()
            except Exception: return None
        return None

    d_start = parse_dt(times[stage_start_idx])
    d_curr = parse_dt(times[-1])
    if d_start and d_curr:
        stage_duration = max(1, (d_curr - d_start).days)
    else:
        stage_duration = n - stage_start_idx

    stage_colors = {
        1: '#64748b', # Slate (Accumulation)
        2: '#10b981', # Green (Markup)
        3: '#f59e0b', # Amber / Orange (Distribution)
        4: '#ef4444'  # Red (Markdown)
    }
    curr_stage_color = stage_colors.get(curr_stage_num, '#f59e0b')

    markers = []
    last_signal_idx = -10
    last_signal_type = None

    for i in range(1, n):
        t = times[i]
        c = closes[i]
        prev_c = closes[i-1]
        o = candles[i].get('open', c)
        h = candles[i].get('high', c)
        l = candles[i].get('low', c)
        e20 = ema20_vals[i]
        e50 = ema50_vals[i]
        e200 = ema200_vals[i]
        prev_e50 = ema50_vals[i-1]
        prev_e200 = ema200_vals[i-1]
        st = stages[i]
        prev_st = stages[i-1]

        # 1. FULL EXIT (E) — below EMA 200 or Stage 4 trigger
        if (c < e200 and prev_c >= prev_e200) or (prev_st != 4 and st == 4 and last_signal_type != 'E'):
            markers.append({
                'time': t,
                'position': 'aboveBar',
                'color': '#a855f7',
                'shape': 'arrowDown',
                'text': 'E'
            })
            last_signal_idx = i
            last_signal_type = 'E'
            continue

        # 2. HALF SELL (HS) — below EMA 50
        if (c < e50 and prev_c >= prev_e50) and (prev_st in (2, 3) or st == 3) and last_signal_type not in ('HS', 'E'):
            markers.append({
                'time': t,
                'position': 'aboveBar',
                'color': '#ef4444',
                'shape': 'arrowDown',
                'text': 'HS'
            })
            last_signal_idx = i
            last_signal_type = 'HS'
            continue

        # 3. BUY (B) — Initial Stage 2 Breakout
        is_buy_trigger = (
            (st == 2 and prev_st != 2) or
            (st == 2 and c > e20 and c > e50 and prev_c <= e20 and c > o)
        )
        if is_buy_trigger and (i - last_signal_idx >= 6 or last_signal_type in ('E', 'HS')):
            markers.append({
                'time': t,
                'position': 'belowBar',
                'color': '#10b981',
                'shape': 'arrowUp',
                'text': 'B'
            })
            last_signal_idx = i
            last_signal_type = 'B'
            continue

        # 4. ADD (A) — Pyramiding in Stage 2
        if st == 2 and (i - last_signal_idx >= 3) and last_signal_type in ('B', 'A'):
            bounced_20 = (l <= e20 * 1.015 and c > e20 and c > o)
            prev_8_high = max([candles[k].get('high', closes[k]) for k in range(max(0, i-8), i)])
            breakout_high = (c > prev_8_high and c > e20 and c > o)

            if bounced_20 or breakout_high:
                markers.append({
                    'time': t,
                    'position': 'belowBar',
                    'color': '#10b981',
                    'shape': 'arrowUp',
                    'text': 'A'
                })
                last_signal_idx = i
                last_signal_type = 'A'
                continue

        # 5. REDUCE / CAUTION (RS) — warning below 20 EMA in Stage 3
        if st == 3 and c < e20 and prev_c >= e20 and c > e50 and (i - last_signal_idx >= 4):
            markers.append({
                'time': t,
                'position': 'aboveBar',
                'color': '#f59e0b',
                'shape': 'arrowDown',
                'text': 'RS'
            })
            last_signal_idx = i
            last_signal_type = 'RS'
            continue

    return {
        'current_stage': curr_stage_name,
        'current_stage_num': curr_stage_num,
        'duration': stage_duration,
        'stage_color': curr_stage_color,
        'markers': markers,
        'ema20': ema20_series,
        'ema50': ema50_series,
        'ema200': ema200_series
    }


def _compute_wilder_rsi_series(closes, times=None):
    """
    Compute Wilder-smoothed RSI(14) values aligned 1:1 with closes.
    Returns (rsi_series_points, rsi_by_idx).
    """
    n = len(closes)
    rsi = []
    rsi_by_idx = [None] * n
    if n < 15:
        return rsi, rsi_by_idx

    gains = []
    losses = []
    for i in range(1, n):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))

    if len(gains) >= 14:
        avg_gain = sum(gains[:14]) / 14.0
        avg_loss = sum(losses[:14]) / 14.0
        for i in range(13, len(gains)):
            if i > 13:
                avg_gain = (avg_gain * 13 + gains[i]) / 14.0
                avg_loss = (avg_loss * 13 + losses[i]) / 14.0
            rs = avg_gain / avg_loss if avg_loss != 0 else 100.0
            rsi_val = 100.0 - (100.0 / (1.0 + rs)) if avg_loss != 0 else 100.0
            rounded_rsi = round(rsi_val, 2)
            rsi_by_idx[i + 1] = rounded_rsi
            if times is not None:
                rsi.append({'time': times[i + 1], 'value': rounded_rsi})

    return rsi, rsi_by_idx


def _collect_rsi_divergence_candidates(candles, times, rsi_by_idx):
    """
    Extract all valid Regular & Hidden Bullish/Bearish RSI divergence candidates using candle wicks.
    """
    n = len(candles)
    if n < 25 or not rsi_by_idx or len(rsi_by_idx) != n:
        return []

    lows = [float(c['low']) for c in candles]
    highs = [float(c['high']) for c in candles]

    w_left = 3
    w_right = 2
    min_span = 5
    max_span = 55
    min_rsi_delta = 2.0
    min_price_pct = 0.0015  # 0.15% minimum structural wick separation
    min_counter_swing = 4.0
    ob_threshold = 58.0
    os_threshold = 42.0

    low_pivots = []
    high_pivots = []

    start_i = max(14, w_left)
    end_i = n - w_right
    for i in range(start_i, end_i):
        if rsi_by_idx[i] is None:
            continue

        # Local Swing Low (wick low)
        if all(lows[i] <= lows[i - k] for k in range(1, w_left + 1)) and all(lows[i] < lows[i + k] for k in range(1, w_right + 1)):
            r_start = max(14, i - 2)
            r_end = min(n - 1, i + 2)
            best_r_idx = None
            best_r_val = None
            for k in range(r_start, r_end + 1):
                rv = rsi_by_idx[k]
                if rv is not None and (best_r_val is None or rv < best_r_val):
                    best_r_val = rv
                    best_r_idx = k
            if best_r_idx is not None:
                low_pivots.append({
                    'p_idx': i,
                    'time': times[i],
                    'price': round(lows[i], 2),
                    'r_idx': best_r_idx,
                    'r_time': times[best_r_idx],
                    'rsi': round(best_r_val, 2)
                })

        # Local Swing High (wick high)
        if all(highs[i] >= highs[i - k] for k in range(1, w_left + 1)) and all(highs[i] > highs[i + k] for k in range(1, w_right + 1)):
            r_start = max(14, i - 2)
            r_end = min(n - 1, i + 2)
            best_r_idx = None
            best_r_val = None
            for k in range(r_start, r_end + 1):
                rv = rsi_by_idx[k]
                if rv is not None and (best_r_val is None or rv > best_r_val):
                    best_r_val = rv
                    best_r_idx = k
            if best_r_idx is not None:
                high_pivots.append({
                    'p_idx': i,
                    'time': times[i],
                    'price': round(highs[i], 2),
                    'r_idx': best_r_idx,
                    'r_time': times[best_r_idx],
                    'rsi': round(best_r_val, 2)
                })

    def _is_unobstructed_low(p1, p2):
        span_p = p2['p_idx'] - p1['p_idx']
        span_r = p2['r_idx'] - p1['r_idx']
        if span_p <= 1 or span_r <= 1:
            return False
        for k in range(p1['p_idx'] + 1, p2['p_idx']):
            expected_p = p1['price'] + (p2['price'] - p1['price']) * ((k - p1['p_idx']) / float(span_p))
            if lows[k] < expected_p * 0.992:
                return False
        for k in range(p1['r_idx'] + 1, p2['r_idx']):
            rv = rsi_by_idx[k]
            if rv is None:
                continue
            expected_r = p1['rsi'] + (p2['rsi'] - p1['rsi']) * ((k - p1['r_idx']) / float(span_r))
            if rv < expected_r - 1.5:
                return False
        return True

    def _is_unobstructed_high(p1, p2):
        span_p = p2['p_idx'] - p1['p_idx']
        span_r = p2['r_idx'] - p1['r_idx']
        if span_p <= 1 or span_r <= 1:
            return False
        for k in range(p1['p_idx'] + 1, p2['p_idx']):
            expected_p = p1['price'] + (p2['price'] - p1['price']) * ((k - p1['p_idx']) / float(span_p))
            if highs[k] > expected_p * 1.008:
                return False
        for k in range(p1['r_idx'] + 1, p2['r_idx']):
            rv = rsi_by_idx[k]
            if rv is None:
                continue
            expected_r = p1['rsi'] + (p2['rsi'] - p1['rsi']) * ((k - p1['r_idx']) / float(span_r))
            if rv > expected_r + 1.5:
                return False
        return True

    def _scan_side(pivots, is_low_side):
        best_by_p2_and_kind = {}
        for j in range(1, len(pivots)):
            p2 = pivots[j]
            for i in range(j - 1, -1, -1):
                p1 = pivots[i]
                span_p = p2['p_idx'] - p1['p_idx']
                if span_p < min_span:
                    continue
                if span_p > max_span:
                    break
                if p2['r_idx'] <= p1['r_idx']:
                    continue

                price_pct = abs(p2['price'] - p1['price']) / max(p1['price'], 1e-6)
                rsi_diff = p2['rsi'] - p1['rsi']
                if price_pct < min_price_pct or abs(rsi_diff) < min_rsi_delta:
                    continue

                div_kind = None
                is_regular = True
                if is_low_side:
                    mid_vals = [rv for rv in rsi_by_idx[p1['r_idx']:p2['r_idx'] + 1] if rv is not None]
                    if not mid_vals or max(mid_vals) < max(p1['rsi'], p2['rsi']) + min_counter_swing:
                        continue
                    if not _is_unobstructed_low(p1, p2):
                        continue

                    if p2['price'] < p1['price'] and rsi_diff >= min_rsi_delta:
                        div_kind = 'reg_bull'
                        is_regular = True
                    elif p2['price'] > p1['price'] and rsi_diff <= -min_rsi_delta:
                        div_kind = 'hid_bull'
                        is_regular = False
                else:
                    mid_vals = [rv for rv in rsi_by_idx[p1['r_idx']:p2['r_idx'] + 1] if rv is not None]
                    if not mid_vals or min(mid_vals) > min(p1['rsi'], p2['rsi']) - min_counter_swing:
                        continue
                    if not _is_unobstructed_high(p1, p2):
                        continue

                    if p2['price'] > p1['price'] and rsi_diff <= -min_rsi_delta:
                        div_kind = 'reg_bear'
                        is_regular = True
                    elif p2['price'] < p1['price'] and rsi_diff >= min_rsi_delta:
                        div_kind = 'hid_bear'
                        is_regular = False

                if not div_kind:
                    continue

                is_near_zone = (p1['rsi'] <= os_threshold) if is_low_side else (p1['rsi'] >= ob_threshold)
                color = '#10b981' if is_near_zone else '#eab308'
                score = (25.0 if is_near_zone else 0.0) + (8.0 if is_regular else 0.0) + abs(rsi_diff) - (span_p * 0.1)

                key = (p2['p_idx'], div_kind)
                prev_best = best_by_p2_and_kind.get(key)
                if prev_best is None or score > prev_best['score']:
                    best_by_p2_and_kind[key] = {
                        'kind': div_kind,
                        'is_regular': is_regular,
                        'is_bull': is_low_side,
                        'is_near_zone': is_near_zone,
                        'color': color,
                        'p1': p1,
                        'p2': p2,
                        'score': score
                    }
        return list(best_by_p2_and_kind.values())

    return _scan_side(low_pivots, is_low_side=True) + _scan_side(high_pivots, is_low_side=False)


def _select_non_overlapping_divergences(candidates, limit=5):
    """Select non-overlapping divergence candidates ordered chronologically up to `limit`."""
    ordered = sorted(candidates, key=lambda x: (x['p2']['p_idx'], x['score']), reverse=True)
    selected_by_side = {'bull': [], 'bear': []}
    for cand in ordered:
        side = 'bull' if cand['is_bull'] else 'bear'
        c1, c2 = cand['p1']['p_idx'], cand['p2']['p_idx']
        overlaps = any(not (c2 <= acc['p1']['p_idx'] or c1 >= acc['p2']['p_idx']) for acc in selected_by_side[side])
        if not overlaps:
            selected_by_side[side].append(cand)

    combined = sorted(selected_by_side['bull'] + selected_by_side['bear'], key=lambda x: x['p2']['p_idx'], reverse=True)[:limit]
    combined.sort(key=lambda x: x['p2']['p_idx'])
    return combined


def _format_rsi_divergence_payload(selected_items):
    """Build price & RSI trendline drawings and marker arrays from divergence items."""
    label_map = {
        'reg_bull': 'Reg Bull',
        'reg_bear': 'Reg Bear',
        'hid_bull': 'Hid Bull',
        'hid_bear': 'Hid Bear',
    }

    signals = []
    price_lines = []
    price_markers = []
    rsi_lines = []
    rsi_markers = []

    for item in selected_items:
        kind = item['kind']
        p1 = item['p1']
        p2 = item['p2']
        color = item['color']
        line_style = 'solid' if item['is_regular'] else 'dashed'
        short_label = label_map[kind]
        zone_tag = 'OS' if (item['is_bull'] and item['is_near_zone']) else ('OB' if ((not item['is_bull']) and item['is_near_zone']) else '')
        full_badge = f"{short_label} ({zone_tag})" if zone_tag else short_label

        signals.append({
            'kind': kind,
            'label': full_badge,
            'is_bull': item['is_bull'],
            'is_regular': item['is_regular'],
            'is_near_zone': item['is_near_zone'],
            'color': color,
            'p1_idx': p1['p_idx'],
            'p2_idx': p2['p_idx'],
            'time1': p1['time'],
            'price1': p1['price'],
            'rsi1': p1['rsi'],
            'r_time1': p1['r_time'],
            'time2': p2['time'],
            'price2': p2['price'],
            'rsi2': p2['rsi'],
            'r_time2': p2['r_time'],
            'score': round(item['score'], 2)
        })

        price_lines.append({
            'type': 'trendline',
            'kind': kind,
            'isNearZone': item['is_near_zone'],
            'time1': p1['time'],
            'price1': p1['price'],
            'time2': p2['time'],
            'price2': p2['price'],
            'color': color,
            'lineWidth': 2,
            'lineStyle': line_style,
            'name': full_badge,
            'isBull': item['is_bull']
        })

        rsi_lines.append({
            'type': 'trendline',
            'pane': 'rsi',
            'kind': kind,
            'isNearZone': item['is_near_zone'],
            'time1': p1['r_time'],
            'value1': p1['rsi'],
            'time2': p2['r_time'],
            'value2': p2['rsi'],
            'color': color,
            'lineWidth': 2,
            'lineStyle': line_style,
            'name': full_badge,
            'isBull': item['is_bull']
        })

        pos = 'belowBar' if item['is_bull'] else 'aboveBar'
        shape = 'arrowUp' if item['is_bull'] else 'arrowDown'

        price_markers.append({
            'time': p2['time'],
            'position': pos,
            'color': color,
            'shape': shape,
            'text': full_badge
        })

        rsi_markers.append({
            'time': p2['r_time'],
            'position': pos,
            'color': color,
            'shape': shape,
            'text': full_badge
        })

    def _time_key(m):
        t = m['time']
        return (0, int(t)) if isinstance(t, (int, float)) else (1, str(t))

    price_markers.sort(key=_time_key)
    rsi_markers.sort(key=_time_key)

    return {
        'signals': signals,
        'price_lines': price_lines,
        'price_markers': price_markers,
        'rsi_lines': rsi_lines,
        'rsi_markers': rsi_markers
    }


def _empty_rsi_divergence_by_kind():
    """Return an empty per-kind divergence signal map."""
    return {k: [] for k in ('reg_bull', 'reg_bear', 'hid_bull', 'hid_bear')}


def _detect_rsi_divergences(candles, times, rsi_by_idx, max_divergences=5):
    """
    Detect Regular & Hidden Bullish/Bearish RSI(14) divergences using candle wicks.
    Returns up to `max_divergences` most recent non-overlapping setups per chart history,
    plus `by_kind` signals so direct chart settings can filter/recombine any enabled subset.
    """
    candidates = _collect_rsi_divergence_candidates(candles, times, rsi_by_idx)
    if not candidates:
        empty = _format_rsi_divergence_payload([])
        empty['by_kind'] = _empty_rsi_divergence_by_kind()
        return empty

    selected = _select_non_overlapping_divergences(candidates, limit=max_divergences)
    payload = _format_rsi_divergence_payload(selected)
    by_kind = {}
    for kind in ('reg_bull', 'reg_bear', 'hid_bull', 'hid_bear'):
        kind_cands = [c for c in candidates if c['kind'] == kind]
        if kind_cands:
            kind_sel = _select_non_overlapping_divergences(kind_cands, limit=max_divergences)
            by_kind[kind] = _format_rsi_divergence_payload(kind_sel)['signals']
        else:
            by_kind[kind] = []
    payload['by_kind'] = by_kind
    return payload


def detect_rsi_divergences_by_type(candles, max_age_bars=45, max_per_type=5):
    """
    Analyze candles and return active divergences grouped by all 4 types:
    ('reg_bull', 'reg_bear', 'hid_bull', 'hid_bear').
    A type matches if its most recent setup completed within `max_age_bars`.
    Each matching entry provides up to `max_per_type` non-overlapping setups for charting.
    """
    n = len(candles)
    if n < 25:
        return {}
    closes = [float(c['close']) for c in candles]
    times = [c['time'] for c in candles]
    _, rsi_by_idx = _compute_wilder_rsi_series(closes, times)
    candidates = _collect_rsi_divergence_candidates(candles, times, rsi_by_idx)
    if not candidates:
        return {}

    cutoff_idx = max(0, n - max_age_bars)
    out = {}
    for kind in ('reg_bull', 'reg_bear', 'hid_bull', 'hid_bear'):
        kind_cands = [c for c in candidates if c['kind'] == kind]
        if not kind_cands:
            continue
        selected = _select_non_overlapping_divergences(kind_cands, limit=max_per_type)
        if not selected or selected[-1]['p2']['p_idx'] < cutoff_idx:
            continue
        payload = _format_rsi_divergence_payload(selected)
        out[kind] = {
            'latest': payload['signals'][-1],
            'payload': payload
        }
    return out


def calculate_indicators(candles, enabled=None):
    """
    Calculate indicator values for the provided candles.
    If enabled is None: calculates all indicators.
    If enabled is a collection/set of indicator names: only calculates the specified indicators.
    """
    n = len(candles)
    if n == 0:
        return {
            'iwrider': {'current_stage': '', 'current_stage_num': 1, 'duration': 0, 'stage_color': '#64748b', 'markers': [], 'ema20': [], 'ema50': [], 'ema200': []},
            'sma20': [], 'sma50': [], 'sma200': [],
            'ema9': [], 'ema21': [], 'ema50': [],
            'bollinger_upper': [], 'bollinger_middle': [], 'bollinger_lower': [],
            'gann_2day': [],
            'cdrider': [], 'cdrider_buy': [], 'cdrider_sell': [],
            'donchian_upper': [], 'donchian_middle': [], 'donchian_lower': [],
            'donchian_buy': [], 'donchian_super_buy': [], 'donchian_sell': [], 'donchian_signals': [],
            'st_trigger_series': [], 'st_trigger_buy': [], 'st_trigger_sell': [], 'st_trigger_info': {},
            'macd_line': [], 'macd_signal': [], 'macd_hist': [],
            'rsi': [],
            'rsi_divergence': {
                'signals': [], 'price_lines': [], 'price_markers': [],
                'rsi_lines': [], 'rsi_markers': [],
                'by_kind': _empty_rsi_divergence_by_kind()
            }
        }

    enabled_set = None
    if enabled is not None:
        enabled_set = {str(k).lower().strip() for k in enabled}
        if 'all' in enabled_set:
            enabled_set = None
        elif 'none' in enabled_set and len(enabled_set) == 1:
            enabled_set = set()

    closes = [c['close'] for c in candles]
    times = [c['time'] for c in candles]
    
    need_sma20 = enabled_set is None or 'sma20' in enabled_set
    need_sma50 = enabled_set is None or 'sma50' in enabled_set
    need_sma200 = enabled_set is None or 'sma200' in enabled_set
    need_bollinger = enabled_set is None or 'bollinger' in enabled_set

    sma20 = []
    sma50 = []
    sma200 = []
    bollinger_upper = []
    bollinger_lower = []
    bollinger_middle = []
    
    if need_sma20 or need_sma50 or need_sma200 or need_bollinger:
        for i in range(n):
            if i >= 19 and (need_sma20 or need_bollinger):
                window = closes[i-19:i+1]
                avg_20 = sum(window) / 20.0
                if need_sma20:
                    sma20.append({'time': times[i], 'value': round(avg_20, 2)})
                if need_bollinger:
                    variance = sum((x - avg_20) ** 2 for x in window) / 20.0
                    std_dev = math.sqrt(variance)
                    bollinger_middle.append({'time': times[i], 'value': round(avg_20, 2)})
                    bollinger_upper.append({'time': times[i], 'value': round(avg_20 + 2 * std_dev, 2)})
                    bollinger_lower.append({'time': times[i], 'value': round(avg_20 - 2 * std_dev, 2)})
                
            if i >= 49 and need_sma50:
                avg_50 = sum(closes[i-49:i+1]) / 50.0
                sma50.append({'time': times[i], 'value': round(avg_50, 2)})
                
            if i >= 199 and need_sma200:
                avg_200 = sum(closes[i-199:i+1]) / 200.0
                sma200.append({'time': times[i], 'value': round(avg_200, 2)})

    def calc_ema(period):
        if n < period:
            return []
        k = 2.0 / (period + 1)
        ema_list = []
        sma_init = sum(closes[:period]) / float(period)
        curr_ema = sma_init
        ema_list.append({'time': times[period-1], 'value': round(curr_ema, 2)})
        for j in range(period, n):
            curr_ema = (closes[j] * k) + (curr_ema * (1.0 - k))
            ema_list.append({'time': times[j], 'value': round(curr_ema, 2)})
        return ema_list

    need_ema9 = enabled_set is None or 'ema9' in enabled_set
    need_ema21 = enabled_set is None or 'ema21' in enabled_set
    need_ema50 = enabled_set is None or 'ema50' in enabled_set

    ema9 = calc_ema(9) if need_ema9 else []
    ema21 = calc_ema(21) if need_ema21 else []
    ema50 = calc_ema(50) if need_ema50 else []

    macd_line = []
    macd_signal = []
    macd_hist = []
    need_macd = enabled_set is None or 'macd' in enabled_set
    if need_macd and n >= 26:
        k12 = 2.0 / 13.0
        k26 = 2.0 / 27.0
        ema12_val = sum(closes[:12]) / 12.0
        ema26_val = sum(closes[:26]) / 26.0
        
        for j in range(12, 26):
            ema12_val = (closes[j] * k12) + (ema12_val * (1.0 - k12))
            
        macd_vals = []
        macd_times = []
        for j in range(25, n):
            if j > 25:
                ema12_val = (closes[j] * k12) + (ema12_val * (1.0 - k12))
                ema26_val = (closes[j] * k26) + (ema26_val * (1.0 - k26))
            m_val = ema12_val - ema26_val
            macd_vals.append(m_val)
            macd_times.append(times[j])
            macd_line.append({'time': times[j], 'value': round(m_val, 2)})

        if len(macd_vals) >= 9:
            k9 = 2.0 / 10.0
            sig_val = sum(macd_vals[:9]) / 9.0
            macd_signal.append({'time': macd_times[8], 'value': round(sig_val, 2)})
            macd_hist.append({
                'time': macd_times[8],
                'value': round(macd_vals[8] - sig_val, 2),
                'color': '#26a69a' if (macd_vals[8] - sig_val) >= 0 else '#ef5350'
            })
            for j in range(9, len(macd_vals)):
                sig_val = (macd_vals[j] * k9) + (sig_val * (1.0 - k9))
                diff = macd_vals[j] - sig_val
                macd_signal.append({'time': macd_times[j], 'value': round(sig_val, 2)})
                macd_hist.append({
                    'time': macd_times[j],
                    'value': round(diff, 2),
                    'color': '#26a69a' if diff >= 0 else '#ef5350'
                })

    need_rsi_div = enabled_set is None or 'rsi_div' in enabled_set
    need_rsi = enabled_set is None or 'rsi' in enabled_set or need_rsi_div
    rsi, rsi_by_idx = _compute_wilder_rsi_series(closes, times) if need_rsi else ([], [None] * n)

    if need_rsi_div:
        rsi_divergence = _detect_rsi_divergences(candles, times, rsi_by_idx, max_divergences=5)
    else:
        rsi_divergence = _format_rsi_divergence_payload([])
        rsi_divergence['by_kind'] = _empty_rsi_divergence_by_kind()
            
    # Gann 2-Day Swing Low (Trailing Stop)
    gann_2day = []
    need_gann = enabled_set is None or 'gann_2day' in enabled_set or 'gann' in enabled_set
    if need_gann and n >= 3:
        trailing_stop = None
        for i in range(n):
            if i >= 2:
                high0 = candles[i]['high']
                high1 = candles[i-1]['high']
                high2 = candles[i-2]['high']
                if high2 < high1 and high1 < high0:
                    trailing_stop = candles[i-2]['low']
            if trailing_stop is not None:
                gann_2day.append({'time': times[i], 'value': round(trailing_stop, 2)})

    # CDRider Indicator (Supertrend 10, 3.0 ATR)
    cdrider = []
    cdrider_buy = []
    cdrider_sell = []
    need_cdrider = enabled_set is None or 'cdrider' in enabled_set
    if need_cdrider and n >= 10:
        tr = [0.0] * n
        tr[0] = candles[0]['high'] - candles[0]['low']
        for i in range(1, n):
            h = candles[i]['high']
            l = candles[i]['low']
            prev_c = candles[i-1]['close']
            tr[i] = max(h - l, abs(h - prev_c), abs(l - prev_c))

        atr = [0.0] * n
        atr[9] = sum(tr[:10]) / 10.0
        for i in range(10, n):
            atr[i] = (atr[i-1] * 9.0 + tr[i]) / 10.0

        up = [0.0] * n
        dn = [0.0] * n
        trend = [1] * n

        for i in range(10, n):
            hl2 = (candles[i]['high'] + candles[i]['low']) / 2.0
            basic_up = hl2 - (3.0 * atr[i])
            basic_dn = hl2 + (3.0 * atr[i])

            prev_up = up[i-1] if i > 10 else basic_up
            prev_dn = dn[i-1] if i > 10 else basic_dn
            prev_close = candles[i-1]['close']

            curr_up = max(basic_up, prev_up) if prev_close > prev_up else basic_up
            curr_dn = min(basic_dn, prev_dn) if prev_close < prev_dn else basic_dn

            up[i] = curr_up
            dn[i] = curr_dn

            prev_trend = trend[i-1] if i > 10 else 1
            curr_close = candles[i]['close']

            if prev_trend == -1 and curr_close > prev_dn:
                curr_trend = 1
            elif prev_trend == 1 and curr_close < prev_up:
                curr_trend = -1
            else:
                curr_trend = prev_trend

            trend[i] = curr_trend
            val = curr_up if curr_trend == 1 else curr_dn
            time_val = times[i]

            cdrider.append({
                'time': time_val,
                'value': round(val, 2),
                'color': '#10b981' if curr_trend == 1 else '#ef5350'
            })

            if i > 10:
                if curr_trend == 1 and prev_trend == -1:
                    cdrider_buy.append({
                        'time': time_val,
                        'position': 'belowBar',
                        'color': '#10b981',
                        'shape': 'arrowUp',
                        'text': 'BUY'
                    })
                elif curr_trend == -1 and prev_trend == 1:
                    cdrider_sell.append({
                        'time': time_val,
                        'position': 'aboveBar',
                        'color': '#ef5350',
                        'shape': 'arrowDown',
                        'text': 'SELL'
                    })

    # ── BS Donchian Channel with Super B (B/S) ──
    donchian_upper = []
    donchian_middle = []
    donchian_lower = []
    donchian_buy = []
    donchian_super_buy = []
    donchian_sell = []
    donchian_signals = []

    donchian_length = 20
    vol_avg_length = 20
    need_donchian = enabled_set is None or 'donchian' in enabled_set or 'bs_donchian' in enabled_set

    if need_donchian and n >= donchian_length:
        eligible_for_super_b = False
        highs = [c['high'] for c in candles]
        lows = [c['low'] for c in candles]
        opens = [c['open'] for c in candles]
        vols = [float(c.get('volume') or 0) for c in candles]

        for i in range(donchian_length - 1, n):
            win_highs = highs[i - donchian_length + 1 : i + 1]
            win_lows = lows[i - donchian_length + 1 : i + 1]
            up_band = max(win_highs)
            dn_band = min(win_lows)
            mid_band = (up_band + dn_band) / 2.0

            time_val = times[i]
            donchian_upper.append({'time': time_val, 'value': round(up_band, 2)})
            donchian_middle.append({'time': time_val, 'value': round(mid_band, 2)})
            donchian_lower.append({'time': time_val, 'value': round(dn_band, 2)})

            c_open = opens[i]
            c_high = highs[i]
            c_low = lows[i]
            c_close = closes[i]
            c_vol = vols[i]

            is_green = c_close > c_open
            is_red = c_close < c_open

            # Touching condition: band value falls within candle's high-low range
            touching_up = (c_high >= up_band - 0.01) and (c_low <= up_band + 0.01)
            touching_dn = (c_high >= dn_band - 0.01) and (c_low <= dn_band + 0.01)
            touching_mid = (c_high >= mid_band - 0.01) and (c_low <= mid_band + 0.01)

            # Volume condition: volume > 20-period volume SMA
            win_vols = vols[i - vol_avg_length + 1 : i + 1]
            avg_vol = sum(win_vols) / float(vol_avg_length)
            above_avg_vol = c_vol > avg_vol

            # Base signal conditions
            buy_condition = is_green and touching_up
            sell_condition = is_red and touching_mid and above_avg_vol

            # Super B Logic
            if touching_dn or touching_mid:
                eligible_for_super_b = True

            super_b_condition = buy_condition and eligible_for_super_b
            regular_b_condition = buy_condition and not eligible_for_super_b

            if super_b_condition:
                eligible_for_super_b = False

            if regular_b_condition:
                donchian_buy.append({
                    'time': time_val,
                    'position': 'belowBar',
                    'color': '#2962ff',
                    'shape': 'arrowUp',
                    'text': 'B',
                    'size': 1
                })
                donchian_signals.append({
                    'time': time_val,
                    'type': 'buy',
                    'label': 'B',
                    'price': c_close
                })
            elif super_b_condition:
                donchian_super_buy.append({
                    'time': time_val,
                    'position': 'belowBar',
                    'color': '#ffc300',
                    'shape': 'arrowUp',
                    'text': 'SB',
                    'size': 2
                })
                donchian_signals.append({
                    'time': time_val,
                    'type': 'super_buy',
                    'label': 'SB',
                    'price': c_close
                })

            if sell_condition:
                donchian_sell.append({
                    'time': time_val,
                    'position': 'aboveBar',
                    'color': '#ef5350',
                    'shape': 'arrowDown',
                    'text': 'S',
                    'size': 1
                })
                donchian_signals.append({
                    'time': time_val,
                    'type': 'sell',
                    'label': 'S',
                    'price': c_close
                })

    # ── Supertrend Trigger Levels (ST Trigger: ATR 1, Mult 2.5) ──
    st_trigger_series = []
    st_trigger_buy = []
    st_trigger_sell = []
    st_trigger_info = {}
    need_st_trigger = enabled_set is None or 'st_trigger' in enabled_set

    if need_st_trigger and n >= 2:
        st_atr_len = 1
        st_mult = 2.5

        # True Range calculation (ta.atr(1) == True Range)
        st_tr = [0.0] * n
        st_tr[0] = candles[0]['high'] - candles[0]['low']
        for i in range(1, n):
            h = candles[i]['high']
            l = candles[i]['low']
            prev_c = candles[i-1]['close']
            st_tr[i] = max(h - l, abs(h - prev_c), abs(l - prev_c))

        st_f_up = [0.0] * n
        st_f_lo = [0.0] * n
        st_dirn = [1] * n

        for i in range(n):
            c = candles[i]
            src = (c['high'] + c['low']) / 2.0
            ub = src + (st_mult * st_tr[i])
            lb = src - (st_mult * st_tr[i])

            if i == 0:
                st_f_up[0] = ub
                st_f_lo[0] = lb
                st_dirn[0] = 1
                curr_dirn = 1
            else:
                p_up = st_f_up[i-1]
                p_lo = st_f_lo[i-1]
                prev_c = candles[i-1]['close']

                curr_lo = lb if (lb > p_lo or prev_c < p_lo) else p_lo
                curr_up = ub if (ub < p_up or prev_c > p_up) else p_up

                st_f_lo[i] = curr_lo
                st_f_up[i] = curr_up

                prev_dirn = st_dirn[i-1]
                curr_close = c['close']

                if prev_dirn == 1:
                    curr_dirn = -1 if curr_close < curr_lo else 1
                else:
                    curr_dirn = 1 if curr_close > curr_up else -1

                st_dirn[i] = curr_dirn

                # Flips
                if curr_dirn == 1 and prev_dirn == -1:
                    st_trigger_buy.append({
                        'time': times[i],
                        'position': 'belowBar',
                        'color': '#10b981',
                        'shape': 'arrowUp',
                        'text': 'ST Buy'
                    })
                elif curr_dirn == -1 and prev_dirn == 1:
                    st_trigger_sell.append({
                        'time': times[i],
                        'position': 'aboveBar',
                        'color': '#ef5350',
                        'shape': 'arrowDown',
                        'text': 'ST Sell'
                    })

            is_down = (curr_dirn == -1)
            trig = st_f_up[i] if is_down else st_f_lo[i]
            dist_pct = ((trig / c['close']) - 1.0) * 100.0 if c['close'] else 0.0
            dist_pts = trig - c['close']

            st_trigger_series.append({
                'time': times[i],
                'value': round(trig, 2),
                'color': '#ef5350' if is_down else '#10b981',
                'trigger': round(trig, 2),
                'direction': 'SELL' if is_down else 'BUY',
                'dist_pct': round(dist_pct, 2),
                'dist_pts': round(dist_pts, 2)
            })

        latest_c = candles[-1]
        latest_is_down = (st_dirn[-1] == -1)
        latest_trig = st_f_up[-1] if latest_is_down else st_f_lo[-1]
        latest_dist_pct = ((latest_trig / latest_c['close']) - 1.0) * 100.0 if latest_c['close'] else 0.0
        latest_dist_pts = latest_trig - latest_c['close']
        fresh = 1 if (n > 1 and st_dirn[-1] != st_dirn[-2]) else 0

        st_trigger_info = {
            'direction': 'SELL' if latest_is_down else 'BUY',
            'trigger': round(latest_trig, 2),
            'dist_pct': round(latest_dist_pct, 2),
            'dist_pts': round(latest_dist_pts, 2),
            'prev_up': round(st_f_up[-2] if n > 1 else st_f_up[-1], 2),
            'prev_lo': round(st_f_lo[-2] if n > 1 else st_f_lo[-1], 2),
            'fresh': fresh,
            'atr_len': 1,
            'mult': 2.5
        }

    # IWRider 2.0 (Weinstein Stage Analysis + Trend Riding)
    need_iwrider = enabled_set is None or 'iwrider' in enabled_set
    if need_iwrider:
        try:
            iwrider = calculate_iwrider(candles, times, closes, n)
        except Exception as e:
            iwrider = {
                'current_stage': 'Stage 1: Accumulation',
                'current_stage_num': 1,
                'duration': 1,
                'stage_color': '#64748b',
                'markers': [],
                'ema20': [],
                'ema50': [],
                'ema200': []
            }
    else:
        iwrider = {
            'current_stage': '',
            'current_stage_num': 1,
            'duration': 0,
            'stage_color': '#64748b',
            'markers': [],
            'ema20': [],
            'ema50': [],
            'ema200': []
        }

    return {
        'iwrider': iwrider,
        'sma20': sma20,
        'sma50': sma50,
        'sma200': sma200,
        'ema9': ema9,
        'ema21': ema21,
        'ema50': ema50,
        'bollinger_upper': bollinger_upper,
        'bollinger_middle': bollinger_middle,
        'bollinger_lower': bollinger_lower,
        'gann_2day': gann_2day,
        'cdrider': cdrider,
        'cdrider_buy': cdrider_buy,
        'cdrider_sell': cdrider_sell,
        'donchian_upper': donchian_upper,
        'donchian_middle': donchian_middle,
        'donchian_lower': donchian_lower,
        'donchian_buy': donchian_buy,
        'donchian_super_buy': donchian_super_buy,
        'donchian_sell': donchian_sell,
        'donchian_signals': donchian_signals,
        'st_trigger_series': st_trigger_series,
        'st_trigger_buy': st_trigger_buy,
        'st_trigger_sell': st_trigger_sell,
        'st_trigger_info': st_trigger_info,
        'macd_line': macd_line,
        'macd_signal': macd_signal,
        'macd_hist': macd_hist,
        'rsi': rsi,
        'rsi_divergence': rsi_divergence
    }
