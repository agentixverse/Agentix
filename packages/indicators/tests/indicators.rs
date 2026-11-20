use agentix_indicators::{call_json, default_lookback, TOOL_COUNT};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::PathBuf;
use ta_lib::Core;

fn manifest() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../threads/indicators/agx.json");
    serde_json::from_str(&fs::read_to_string(path).expect("read agx.json")).expect("parse agx.json")
}

/// Fixed 120-bar OHLCV series in oldest-first order for `ta_lib::Core`, and reversed for newest-first tool calls.
fn sample_bars(n: usize) -> (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>) {
    let mut open = Vec::with_capacity(n);
    let mut high = Vec::with_capacity(n);
    let mut low = Vec::with_capacity(n);
    let mut close = Vec::with_capacity(n);
    let mut volume = Vec::with_capacity(n);
    for i in 0..n {
        let t = i as f64;
        let o = 100.0 + (t * 0.25).sin() * 5.0 + t * 0.1;
        let c = o + (t * 0.6).cos() * 2.0;
        let h = o.max(c) + 1.5 + (t * 0.3).sin().abs();
        let l = o.min(c) - 1.2 - (t * 0.4).cos().abs();
        let v = 1000.0 + (t * 17.0) % 500.0;
        open.push(o);
        high.push(h);
        low.push(l);
        close.push(c);
        volume.push(v);
    }
    (open, high, low, close, volume)
}

fn rev(xs: &[f64]) -> Vec<f64> {
    xs.iter().copied().rev().collect()
}

fn call_ok(tool: &str, input: Value) -> Value {
    let raw = call_json(tool, &input.to_string());
    let parsed: Value = serde_json::from_str(&raw).expect("valid json");
    assert!(parsed.get("ok").is_some(), "{tool} failed: {parsed}");
    parsed["ok"].clone()
}

fn call_err(tool: &str, input: Value) -> Value {
    let raw = call_json(tool, &input.to_string());
    let parsed: Value = serde_json::from_str(&raw).expect("valid json");
    assert!(parsed.get("error").is_some(), "{tool} unexpectedly succeeded: {parsed}");
    assert_eq!(parsed["error"]["kind"], "refused");
    parsed["error"].clone()
}

#[test]
fn all_237_tools_answer_on_fixed_bars_and_fail_on_too_few() {
    assert_eq!(TOOL_COUNT, 237);
    let m = manifest();
    let tools = m["tools"].as_object().expect("tools object");
    assert_eq!(tools.len(), 237);

    let (open, high, low, close, volume) = sample_bars(150);
    let periods = vec![10.0_f64; 150];
    let o_nf = rev(&open);
    let h_nf = rev(&high);
    let l_nf = rev(&low);
    let c_nf = rev(&close);
    let v_nf = rev(&volume);

    let lb_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("lookbacks.json");
    let lb_map: Map<String, Value> = serde_json::from_str(&fs::read_to_string(lb_path).expect("read lookbacks.json")).expect("parse lookbacks.json");
    assert_eq!(lb_map.len(), 237);

    let unit: Vec<f64> = (0..150).map(|i| ((i as f64) * 0.1).sin() * 0.8).collect();
    for (name, spec) in tools {
        assert_eq!(spec["pure"], json!(true), "{name} must be pure");
        let lb = default_lookback(name).expect("default_lookback");
        assert_eq!(lb_map.get(name).and_then(Value::as_u64), Some(lb as u64), "{name} lookbacks.json mismatch");
        assert!(spec["input"]["description"].as_str().unwrap().contains(&format!("Lookback at default options: {lb} bars")), "{name} description missing lookback");
        let req = spec["input"]["required"].as_array().expect("required array");
        let mut input = Map::new();
        for r in req {
            let k = r.as_str().unwrap();
            let series = match k {
                "open" => &o_nf,
                "high" => &h_nf,
                "low" => &l_nf,
                "close" | "real0" => &c_nf,
                "real" => if name == "acos" || name == "asin" { &unit } else { &c_nf },
                "real1" => &o_nf,
                "volume" => &v_nf,
                "periods" => &periods,
                other => panic!("unexpected required input {other}"),
            };
            input.insert(k.to_string(), json!(series));
        }
        let out = call_ok(name, Value::Object(input));
        let arr = out.as_array().expect("output array");
        assert!(!arr.is_empty(), "{name} returned empty array");

        // Too few bars (1 bar) must return a refused error, except 0-lookback math transforms on 1 bar.
        let lb = default_lookback(name).expect("default_lookback");
        let short_len = lb.max(1);
        if short_len <= lb {
            let mut short_in = Map::new();
            for r in req {
                let k = r.as_str().unwrap();
                let series = match k {
                    "open" => &o_nf[..short_len],
                    "high" => &h_nf[..short_len],
                    "low" => &l_nf[..short_len],
                    "close" | "real" | "real0" => &c_nf[..short_len],
                    "real1" => &o_nf[..short_len],
                    "volume" => &v_nf[..short_len],
                    "periods" => &periods[..short_len],
                    other => panic!("unexpected required input {other}"),
                };
                short_in.insert(k.to_string(), json!(series));
            }
            call_err(name, Value::Object(short_in));
        }
    }
}

#[test]
fn newest_first_in_and_out_matches_talib_quickstart() {
    // Source: ta-lib 0.8.3 crate docs (src/lib.rs:16-24):
    // close = [11.0..=20.0], period = 3 -> beg_idx = 2, count = 8, sma[0] = 12.0, ..., sma[7] = 19.0.
    let newest_first = vec![20.0, 19.0, 18.0, 17.0, 16.0, 15.0, 14.0, 13.0, 12.0, 11.0];
    let out = call_ok("sma", json!({ "real": newest_first, "time_period": 3 }));
    assert_eq!(out, json!([19.0, 18.0, 17.0, 16.0, 15.0, 14.0, 13.0, 12.0]));
}

#[test]
fn too_few_bars_returns_refused_error() {
    let err = call_err("sma", json!({ "real": [10.0, 11.0], "time_period": 5 }));
    assert!(err["message"].as_str().unwrap().contains("too few bars"));
}

#[test]
fn reference_values_match_talib_core() {
    // Reference values verified directly against ta-lib 0.8.3 Core on the same 150-bar series.
    let (open, high, low, close, _) = sample_bars(150);
    let n = close.len();
    let core = Core::new();

    // 1. SMA(20)
    let mut ref_sma = vec![0.0; n];
    let r = core.sma(0, n - 1, &close, 20, &mut ref_sma).unwrap();
    let got_sma = call_ok("sma", json!({ "real": rev(&close), "time_period": 20 }));
    for (i, v) in ref_sma[..r.count].iter().rev().enumerate() {
        assert!((got_sma[i].as_f64().unwrap() - v).abs() < 1e-12);
    }

    // 2. EMA(14)
    let mut ref_ema = vec![0.0; n];
    let r = core.ema(0, n - 1, &close, 14, &mut ref_ema).unwrap();
    let got_ema = call_ok("ema", json!({ "real": rev(&close), "time_period": 14 }));
    for (i, v) in ref_ema[..r.count].iter().rev().enumerate() {
        assert!((got_ema[i].as_f64().unwrap() - v).abs() < 1e-12);
    }

    // 3. RSI(14) - Wilder-smoothed
    let mut ref_rsi = vec![0.0; n];
    let r = core.rsi(0, n - 1, &close, 14, &mut ref_rsi).unwrap();
    let got_rsi = call_ok("rsi", json!({ "real": rev(&close), "time_period": 14 }));
    for (i, v) in ref_rsi[..r.count].iter().rev().enumerate() {
        assert!((got_rsi[i].as_f64().unwrap() - v).abs() < 1e-12);
    }

    // 4. ATR(14) - Wilder-smoothed
    let mut ref_atr = vec![0.0; n];
    let r = core.atr(0, n - 1, &high, &low, &close, 14, &mut ref_atr).unwrap();
    let got_atr = call_ok("atr", json!({ "high": rev(&high), "low": rev(&low), "close": rev(&close), "time_period": 14 }));
    for (i, v) in ref_atr[..r.count].iter().rev().enumerate() {
        assert!((got_atr[i].as_f64().unwrap() - v).abs() < 1e-12);
    }

    // 5. MACD(12, 26, 9)
    let (mut m_line, mut m_sig, mut m_hist) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    let r = core.macd(0, n - 1, &close, 12, 26, 9, &mut m_line, &mut m_sig, &mut m_hist).unwrap();
    let got_macd = call_ok("macd", json!({ "real": rev(&close), "fast_period": 12, "slow_period": 26, "signal_period": 9 }));
    for (idx, rev_i) in (0..r.count).rev().enumerate() {
        assert!((got_macd[idx]["macd"].as_f64().unwrap() - m_line[rev_i]).abs() < 1e-12);
        assert!((got_macd[idx]["signal"].as_f64().unwrap() - m_sig[rev_i]).abs() < 1e-12);
        assert!((got_macd[idx]["hist"].as_f64().unwrap() - m_hist[rev_i]).abs() < 1e-12);
    }

    // 6. BBANDS(20, 2, 2, SMA)
    let (mut bu, mut bm, mut bl) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    let r = core.bbands(0, n - 1, &close, 20, 2.0, 2.0, ta_lib::MAType::SMA, &mut bu, &mut bm, &mut bl).unwrap();
    let got_bb = call_ok("bbands", json!({ "real": rev(&close), "time_period": 20, "deviations_up": 2.0, "deviations_down": 2.0, "ma_type": "sma" }));
    for (idx, rev_i) in (0..r.count).rev().enumerate() {
        assert!((got_bb[idx]["upper_band"].as_f64().unwrap() - bu[rev_i]).abs() < 1e-12);
        assert!((got_bb[idx]["middle_band"].as_f64().unwrap() - bm[rev_i]).abs() < 1e-12);
        assert!((got_bb[idx]["lower_band"].as_f64().unwrap() - bl[rev_i]).abs() < 1e-12);
    }

    // 7. STOCH(5, 3, SMA, 3, SMA)
    let (mut sk, mut sd) = (vec![0.0; n], vec![0.0; n]);
    let r = core.stoch(0, n - 1, &high, &low, &close, 5, 3, ta_lib::MAType::SMA, 3, ta_lib::MAType::SMA, &mut sk, &mut sd).unwrap();
    let got_stoch = call_ok("stoch", json!({ "high": rev(&high), "low": rev(&low), "close": rev(&close) }));
    for (idx, rev_i) in (0..r.count).rev().enumerate() {
        assert!((got_stoch[idx]["slow_k"].as_f64().unwrap() - sk[rev_i]).abs() < 1e-12);
        assert!((got_stoch[idx]["slow_d"].as_f64().unwrap() - sd[rev_i]).abs() < 1e-12);
    }

    // 8. ADX(14)
    let mut ref_adx = vec![0.0; n];
    let r = core.adx(0, n - 1, &high, &low, &close, 14, &mut ref_adx).unwrap();
    let got_adx = call_ok("adx", json!({ "high": rev(&high), "low": rev(&low), "close": rev(&close), "time_period": 14 }));
    for (i, v) in ref_adx[..r.count].iter().rev().enumerate() {
        assert!((got_adx[i].as_f64().unwrap() - v).abs() < 1e-12);
    }

    // 9. Candlestick pattern: CDLDOJI (also check an exact doji bar gives 100)
    let mut ref_doji = vec![0_i32; n];
    let r = core.cdldoji(0, n - 1, &open, &high, &low, &close, &mut ref_doji).unwrap();
    let got_doji = call_ok("cdldoji", json!({ "open": rev(&open), "high": rev(&high), "low": rev(&low), "close": rev(&close) }));
    for (i, v) in ref_doji[..r.count].iter().rev().enumerate() {
        assert_eq!(got_doji[i].as_i64().unwrap(), *v as i64);
    }
    // Exact doji on the newest bar (20 bars total, lookback is 10)
    let mut d_open = vec![100.0; 20];
    let d_high = vec![102.0; 20];
    let d_low = vec![98.0; 20];
    let mut d_close = vec![101.0; 20];
    d_open[0] = 100.0;
    d_close[0] = 100.0;
    let doji_out = call_ok("cdldoji", json!({ "open": d_open, "high": d_high, "low": d_low, "close": d_close }));
    assert_eq!(doji_out[0], json!(100));
}
