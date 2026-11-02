package main

import (
	"slices"
	"strings"
	"testing"
)

const breakout = "close(0) > highest(high, 20, 1) && volume(0) > 1.5 * sma(volume, 20, 1)"

// The cases S1 ran in Bun and workerd, with the verdicts both gave.
func TestCheck(t *testing.T) {
	env, err := newEnv()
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
		{"probe", "rsi(14) > 70.0", "a function that doesn't exist", false, "undeclared reference to 'rsi'"},
		{"probe", "close(-1) > close(0)", "reaches past the bar that just closed", false, "close: the bars back must be a fixed whole number"},
		{"probe", "highest(high, 20, 1 + 1) > 0.0", "an offset that isn't a fixed number", false, "highest: the bars skipped must be a fixed whole number"},
		{"probe", "sma(volume, 20.5, 1) > 0.0", "a length that isn't whole", false, "no matching overload for 'sma'"},
		{"stop", "close(0) - 2.0 * atr(14)", "a stop two ATRs under the close", true, ""},
		// Open question 4 on the roadmap: CEL never mixes whole numbers and decimals.
		{"stop", "close(0) - 2 * atr(14)", "the same stop, written with 2", false, "no matching overload for '_*_'"},
		{"probe", "close(0) > 3000", "a price against a whole number", false, "no matching overload for '_>_'"},
		{"lever", "true", "a kind that doesn't exist", false, "no block kind lever"},
	}
	for _, c := range cases {
		r, _ := check(env, c.kind, c.src)
		if r.OK != c.ok {
			t.Errorf("%s: ok = %v, want %v (%v)", c.why, r.OK, c.ok, r.Errors)
		}
		if c.says != "" && !strings.Contains(strings.Join(r.Errors, "\n"), c.says) {
			t.Errorf("%s: errors %v don't say %q", c.why, r.Errors, c.says)
		}
	}
}

func TestWarmUpAndInputsAreReadFromTheBlock(t *testing.T) {
	env, _ := newEnv()
	r, _ := check(env, "probe", breakout)
	if r.WarmUp != 21 {
		t.Errorf("warm-up = %d, want 21: 20 bars, skipping the one that just closed", r.WarmUp)
	}
	if !slices.Equal(r.Inputs, []string{"close", "high", "volume"}) {
		t.Errorf("inputs = %v", r.Inputs)
	}
	if s, _ := check(env, "stop", "close(0) - 2.0 * atr(14)"); s.WarmUp != 15 {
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
	env, _ := newEnv()
	if a := evaluate(env, "probe", breakout, rising(21)); a.Value != true {
		t.Errorf("breakout on rising bars = %+v, want true", a)
	}
	flat := rising(21)
	flat[20][5] = 10
	if a := evaluate(env, "probe", breakout, flat); a.Value != false {
		t.Errorf("breakout without the volume = %+v, want false", a)
	}
	if a := evaluate(env, "probe", breakout, rising(20)); a.Value != nil || !strings.Contains(a.Unknown, "needs 21 bars") {
		t.Errorf("too few bars = %+v, want unknown", a)
	}
	stop := evaluate(env, "stop", "close(0) - 2.0 * atr(14)", rising(15))
	if v, ok := stop.Value.(float64); !ok || v >= 114.4 {
		t.Errorf("stop = %+v, want a price under the close", stop)
	}
}
