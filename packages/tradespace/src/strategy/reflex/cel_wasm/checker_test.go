package main

import (
	"cel.dev/cel-go/common/types"
	"slices"
	"strings"
	"testing"
)

const breakout = "close(0) > highest(high, 20, 1) && volume(0) > 1.5 * sma(volume, 20, 1)"

// The cases S1 ran in Bun and workerd, with the verdicts both gave.
func TestCheck(t *testing.T) {
	env, err := newEnvs()
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		kind, src, why string
		ok             bool
		says           string
	}{
		{"probe", breakout, "the breakout probe from the docs", true, ""},
		{"probe", "close(0) - 1.0", "returns a price, not true or false", false, "a probe must return bool"},
		{"probe", "rsx(14) > 70.0", "a function that doesn't exist", false, "undeclared reference to 'rsx'"},
		{"probe", "rsi(14) > 70.0 && ema(close, 9, 0) > sma(close, 20, 0)", "the indicator library", true, ""},
		{"probe", "position > 1.0", "a probe can't see the trade", false, "undeclared reference to 'position'"},
		{"auto_exit", "position > 0.0 && bars_held > 5 && close(0) < entry_price", "an exit sees the trade", true, ""},
		{"threshold", "open_missions > 2 || realized['paper:usdc'] < -100", "a threshold sees the sector's facts", true, ""},
		{"threshold", "close(0) > 1.0", "a threshold sees no bars", false, "undeclared reference to 'close'"},
		{"probe", "close(0) > 3000", "a whole number next to a price", true, ""},
		{"probe", "close(0) > 2 * atr(14) + 1", "whole numbers deep inside a price", true, ""},
		{"auto_exit", "bars_held * 2 > 5", "whole numbers stay whole", true, ""},
		{"probe", "close(-1) > close(0)", "reaches past the bar that just closed", false, "close: the bars back must be a fixed whole number"},
		{"probe", "highest(high, 20, 1 + 1) > 0.0", "an offset that isn't a fixed number", false, "highest: the bars skipped must be a fixed whole number"},
		{"probe", "sma(volume, 20.5, 1) > 0.0", "a length that isn't whole", false, "no matching overload for 'sma'"},
		{"stop", "close(0) - 2.0 * atr(14)", "a stop two ATRs under the close", true, ""},
		// Open question 4 on the roadmap, closed: arithmetic mixes whole numbers and decimals.
		{"stop", "close(0) - 2 * atr(14)", "the same stop, written with 2", true, ""},
		{"lever", "true", "a kind that doesn't exist", false, "no block kind lever"},
	}
	for _, c := range cases {
		r, _ := check(env, c.kind, c.src, nil)
		if r.OK != c.ok {
			t.Errorf("%s: ok = %v, want %v (%v)", c.why, r.OK, c.ok, r.Errors)
		}
		if c.says != "" && !strings.Contains(strings.Join(r.Errors, "\n"), c.says) {
			t.Errorf("%s: errors %v don't say %q", c.why, r.Errors, c.says)
		}
	}
}

func TestWarmUpAndInputsAreReadFromTheBlock(t *testing.T) {
	env, _ := newEnvs()
	r, _ := check(env, "probe", breakout, nil)
	if r.WarmUp != 21 {
		t.Errorf("warm-up = %d, want 21: 20 bars, skipping the one that just closed", r.WarmUp)
	}
	if !slices.Equal(r.Inputs, []string{"close", "high", "volume"}) {
		t.Errorf("inputs = %v", r.Inputs)
	}
	if s, _ := check(env, "stop", "close(0) - 2.0 * atr(14)", nil); s.WarmUp != 15 {
		t.Errorf("atr(14) warm-up = %d, want 15: it reads the close before its first bar", s.WarmUp)
	}
	if len(r.Cost) != 2 || r.Cost[0] > r.Cost[1] {
		t.Errorf("cost bounds = %v", r.Cost)
	}
}

// Bars rising one a bar, with volume doubling on the last: the breakout fires.
func rising(n int) []Bar {
	bs := make([]Bar, n)
	for i := range bs {
		p := 100 + float64(i)
		bs[i] = Bar{float64(i) * 60_000, p, p + 0.5, p - 0.5, p + 0.4, 10}
	}
	bs[n-1][5] = 20
	return bs
}

func TestEvaluate(t *testing.T) {
	env, _ := newEnvs()
	if a := evaluate(env, "probe", breakout, rising(21), nil, Inputs{}); a.Value != true {
		t.Errorf("breakout on rising bars = %+v, want true", a)
	}
	flat := rising(21)
	flat[20][5] = 10
	if a := evaluate(env, "probe", breakout, flat, nil, Inputs{}); a.Value != false {
		t.Errorf("breakout without the volume = %+v, want false", a)
	}
	if a := evaluate(env, "probe", breakout, rising(20), nil, Inputs{}); a.Value != nil || !strings.Contains(a.Unknown, "needs 21 bars") {
		t.Errorf("too few bars = %+v, want unknown", a)
	}
	stop := evaluate(env, "stop", "close(0) - 2.0 * atr(14)", rising(15), nil, Inputs{})
	if v, ok := stop.Value.(float64); !ok || v >= 114.4 {
		t.Errorf("stop = %+v, want a price under the close", stop)
	}
}

func TestWhatEachKindIsGiven(t *testing.T) {
	env, _ := newEnvs()
	if a := evaluate(env, "auto_exit", "bars_held > 2 && position > 0.5 && close(0) > entry_price", rising(2), map[string]any{"position": 1.0, "entry_price": 100.0, "bars_held": int64(3)}, Inputs{}); a.Value != true {
		t.Errorf("an exit given the trade = %+v", a)
	}
	if a := evaluate(env, "threshold", "open_missions > 1", nil, map[string]any{"open_missions": int64(2), "fills": int64(0), "realized": map[string]any{}}, Inputs{}); a.Value != true {
		t.Errorf("a threshold given the facts = %+v", a)
	}
	if a := evaluate(env, "stop", "close(0) - 2 * atr(14)", rising(16), nil, Inputs{}); a.Value == nil {
		t.Errorf("a price with a whole number in it = %+v", a)
	}
	if a := evaluate(env, "probe", "1 / 0 > 0", rising(1), nil, Inputs{}); a.Value != nil || a.Unknown == "" {
		t.Errorf("a block that fails at run time = %+v, want unknown", a)
	}
}

func TestAnIndicatorDoesntDependOnHowManyBarsItWasGiven(t *testing.T) {
	env, _ := newEnvs()
	long, short := rising(100), rising(100)[100-27:]
	for _, src := range []string{"ema(close, 9, 0) > 0.0", "rsi(14) > 0.0"} {
		if a := evaluate(env, "probe", src, short, nil, Inputs{}); a.Value != true {
			t.Errorf("%s on its warm-up = %+v", src, a)
		}
	}
	bars = long
	want := ema(types.String("close"), types.Int(9), types.Int(0))
	bars = short
	got := ema(types.String("close"), types.Int(9), types.Int(0))
	bars = nil
	if want != got {
		t.Errorf("ema over 100 bars = %v, and over its window = %v", want, got)
	}
}

func TestAWholeRunInOneCall(t *testing.T) {
	env, _ := newEnvs()
	bs := rising(30)
	f := fires(env, "probe", "close(0) > close(1)", Run{Bars: bs, Ms: 60_000}, nil)
	if len(f.Fires) != 29 || f.Fires[0] != 1 || f.Fires[28] != 29 {
		t.Errorf("fires = %+v", f)
	}
	// The same answer as asking bar by bar, with what the bar-by-bar reflex was handed.
	for i := 20; i < 30; i++ {
		want := evaluate(env, "probe", breakout, bs[:i+1], nil, Inputs{}).Value == true
		got := slices.Contains(fires(env, "probe", breakout, Run{Bars: bs, Ms: 60_000}, nil).Fires, i)
		if want != got {
			t.Errorf("bar %d: %v one at a time, %v in a run", i, want, got)
		}
	}
	bad := fires(env, "probe", "1 / 0 > 0", Run{Bars: bs, Ms: 60_000}, nil)
	if bad.Unknowns != 30 || len(bad.Reasons) != unknownsKept {
		t.Errorf("failing every bar = %+v", bad)
	}
	if r, _ := check(env, "auto_exit", "bars_held > 2", nil); !r.Trade {
		t.Errorf("an exit reading its trade should say so: %+v", r)
	}
	if r, _ := check(env, "auto_exit", "close(0) > 1.0", nil); r.Trade {
		t.Errorf("one that doesn't shouldn't: %+v", r)
	}
	if a := at(env, "stop", "close(0) - 1.0", Run{Bars: bs, Ms: 60_000}, 5, nil, nil); a.Value != bs[5][4]-1 {
		t.Errorf("at bar 5 = %+v", a)
	}
}

func TestAValueIsPutInBeforeTheChecks(t *testing.T) {
	env, _ := newEnvs()
	r, _ := check(env, "stop", "close(0) - stop_atr * atr(n)", map[string]float64{"stop_atr": 2.5, "n": 14})
	if !r.OK || r.WarmUp != 15 {
		t.Fatalf("a value as a lookback: %+v", r)
	}
	if r, _ := check(env, "stop", "close(0) - stop_atr * atr(14)", nil); r.OK {
		t.Fatal("a value nobody stated must be refused")
	}
	if r, _ := check(env, "probe", "close(n) > 0.0", map[string]float64{"n": 1.5}); r.OK {
		t.Fatal("a lookback of 1.5 isn't a fixed whole number")
	}
}

func TestWhatABlockReadsIsReadFromIt(t *testing.T) {
	env, _ := newEnvs()
	r, _ := check(env, "condition", `close("1d", 0) > sma("1d", close, 20, 1) && data("news", "score") > 0.0 && quote("bid") > 1.0`, nil)
	if !r.OK {
		t.Fatalf("%+v", r)
	}
	if len(r.Reads) != 3 || r.Reads[0].Kind != "bars" || r.Reads[0].Interval != "1d" || r.Reads[0].Reach != 21 || r.Reads[1].Role != "news" || r.Reads[2].Kind != "quote" {
		t.Fatalf("reads: %+v", r.Reads)
	}
	if r.WarmUp != 0 {
		t.Fatalf("another interval's reach isn't this one's warm-up: %d", r.WarmUp)
	}
	if r, _ := check(env, "probe", `close("x", 0) > 0.0`, nil); r.OK {
		t.Fatal("not an interval")
	}
	if r, _ := check(env, "probe", `data("a" + "b", "c") > 0.0`, nil); r.OK {
		t.Fatal("a read that isn't written out can't be known before it runs")
	}
}

func TestAnotherIntervalAndDataAreReadAsOfTheClose(t *testing.T) {
	env, _ := newEnvs()
	hour := float64(3_600_000)
	var own, day []Bar
	for i := 0; i < 48; i++ {
		v := float64(100 + i)
		own = append(own, Bar{float64(i) * hour, v, v, v, v, 1})
	}
	for i := 0; i < 3; i++ {
		v := float64(1000 + i)
		day = append(day, Bar{float64(i) * 24 * hour, v, v, v, v, 1})
	}
	run := Run{Bars: own, Ms: hour, Others: map[string]OtherBars{"1d": {Ms: 24 * hour, Bars: day}}, Data: map[string][]Item{"news": {{VisibleAt: 10 * hour, Fields: map[string]float64{"score": 7}}}}}
	// Hour 22 closes before the first day does, so no daily bar is known; hour 23 closes with it.
	if a := at(env, "stop", `close("1d", 0)`, run, 22, nil, nil); a.Value != nil {
		t.Fatalf("a daily bar seen before it closed: %+v", a)
	}
	if a := at(env, "stop", `close("1d", 0)`, run, 23, nil, nil); a.Value != 1000.0 {
		t.Fatalf("the daily bar once closed: %+v", a)
	}
	if a := at(env, "stop", `data("news", "score")`, run, 8, nil, nil); a.Value != nil {
		t.Fatalf("an item seen before it was visible: %+v", a)
	}
	if a := at(env, "stop", `data("news", "score")`, run, 9, nil, nil); a.Value != 7.0 {
		t.Fatalf("an item once visible: %+v", a)
	}
	f := fires(env, "probe", `close("1d", 0) > 0.0`, run, nil)
	if len(f.Fires) != 25 || f.Fires[0] != 23 || f.Unknowns != 23 {
		t.Fatalf("over a run: %+v", f)
	}
}
