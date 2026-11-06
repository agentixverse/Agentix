/*
Checks a block against its kind before it can be saved, and evaluates it on the bar that has just
closed. cel-go's checker gives the types; a walk over its tree refuses look-ahead and offsets that
aren't fixed, and reads the block's warm-up and inputs from it.

Owns:    —
Offers:  check, evaluate, Report
Asks:    —
Was:     services/strategy/invariant-evaluator.ts (blocks as JS, run in workerd)
Spec:    docs/concepts/strategies.mdx#a-block
Spec:    context/build-plan.md (S1: the checks and their measurements)
Status:  built (2.3)
*/
package main

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"cel.dev/cel-go/cel"
	celast "cel.dev/cel-go/common/ast"
	"cel.dev/cel-go/common/cost"
	"cel.dev/cel-go/common/operators"
	"cel.dev/cel-go/common/types"
)

// What each kind must return. What each can see is in newEnvs.
var kindReturns = map[string]*cel.Type{
	"probe":     cel.BoolType,
	"condition": cel.BoolType,
	"stop":      cel.DoubleType,
	"target":    cel.DoubleType,
	"auto_exit": cel.BoolType,
	"threshold": cel.BoolType,
}

const (
	maxNodes    = 200
	maxLookback = 5000
	costLimit   = 100_000
)

type Report struct {
	OK      bool     `json:"ok"`
	Errors  []string `json:"errors,omitempty"`
	Returns string   `json:"returns,omitempty"`
	WarmUp  int      `json:"warm_up"`
	Inputs  []string `json:"inputs,omitempty"`
	Nodes   int      `json:"nodes"`
	Cost    []uint64 `json:"cost,omitempty"`
	// It reads the trade, so its answer depends on what the fills cost.
	Trade bool `json:"trade,omitempty"`
	// What it reads beyond its own bars: its needs, read from it.
	Reads []Read `json:"reads,omitempty"`
}

// One thing a block reads. Which one is fixed in its text, so it is known before it runs.
type Read struct {
	Kind     string `json:"kind"`
	Interval string `json:"interval,omitempty"`
	Reach    int    `json:"reach,omitempty"`
	Role     string `json:"role,omitempty"`
	Field    string `json:"field,omitempty"`
}

type noEstimates struct{}

func (noEstimates) EstimateCallCost(string, string, *cost.AstNode, []cost.AstNode) *cost.CallEstimate {
	return nil
}
func (noEstimates) EstimateSize(cost.AstNode) *cost.SizeEstimate { return nil }

func literalInt(e celast.Expr) (int64, bool) {
	if e.Kind() != celast.LiteralKind {
		return 0, false
	}
	v, ok := e.AsLiteral().(types.Int)
	return int64(v), ok
}

var wholeOperators = map[string]bool{
	operators.Add: true, operators.Subtract: true, operators.Multiply: true, operators.Divide: true,
	operators.Less: true, operators.LessEquals: true, operators.Greater: true, operators.GreaterEquals: true,
	operators.Equals: true, operators.NotEquals: true,
}

// What an auto exit reads of its trade.
var tradeNames = map[string]bool{"position": true, "entry_price": true, "bars_held": true}

// The only names in the language that hold whole numbers.
var wholeNames = map[string]bool{"bars_held": true, "open_missions": true, "fills": true}

func isWhole(e celast.Expr) bool {
	switch e.Kind() {
	case celast.LiteralKind:
		_, ok := e.AsLiteral().(types.Int)
		return ok
	case celast.IdentKind:
		return wholeNames[e.AsIdent()]
	case celast.CallKind:
		c := e.AsCall()
		if !wholeOperators[c.FunctionName()] || len(c.Args()) != 2 {
			return false
		}
		return isWhole(c.Args()[0]) && isWhole(c.Args()[1])
	}
	return false
}

// CEL keeps whole numbers and decimals apart, so a block couldn't say 2 * atr(14) or close(0) > 3000.
// A whole number written next to anything that isn't whole is read as a decimal. Only literals
// change, and only as operands, so close(0) and sma(close, 20, 1) keep their whole arguments.
func wholeNextToPrice(root celast.Expr) {
	factory := celast.NewExprFactory()
	celast.PostOrderVisit(root, celast.NewExprVisitor(func(e celast.Expr) {
		if e.Kind() != celast.CallKind {
			return
		}
		c := e.AsCall()
		if !wholeOperators[c.FunctionName()] || len(c.Args()) != 2 {
			return
		}
		a, b := c.Args()[0], c.Args()[1]
		for _, pair := range [][2]celast.Expr{{a, b}, {b, a}} {
			lit, other := pair[0], pair[1]
			if v, ok := literalInt(lit); ok && !isWhole(other) {
				lit.SetKindCase(factory.NewLiteral(lit.ID(), types.Double(float64(v))))
			}
		}
	}))
}

// A named value goes into the block as the number it is, before anything else reads the block, so a
// value can be a lookback and every check still sees a fixed number.
func putValues(root celast.Expr, values map[string]float64) {
	factory := celast.NewExprFactory()
	celast.PostOrderVisit(root, celast.NewExprVisitor(func(e celast.Expr) {
		if e.Kind() != celast.IdentKind {
			return
		}
		v, ok := values[e.AsIdent()]
		if !ok {
			return
		}
		if v == float64(int64(v)) {
			e.SetKindCase(factory.NewLiteral(e.ID(), types.Int(int64(v))))
		} else {
			e.SetKindCase(factory.NewLiteral(e.ID(), types.Double(v)))
		}
	}))
}

var intervalShape = regexp.MustCompile(`^[0-9]+[smhdw]$`)

func literalString(e celast.Expr) (string, bool) {
	if e.Kind() != celast.LiteralKind {
		return "", false
	}
	v, ok := e.AsLiteral().(types.String)
	return string(v), ok
}

func check(envs Envs, kind, src string, values map[string]float64) (Report, *cel.Ast) {
	r := Report{}
	want, ok := kindReturns[kind]
	env := envs[kind]
	if !ok || env == nil {
		r.Errors = append(r.Errors, "no block kind "+kind)
		return r, nil
	}
	parsed, iss := env.Parse(src)
	if iss != nil && iss.Err() != nil {
		r.Errors = append(r.Errors, strings.Split(iss.Err().Error(), "\n")[0])
		return r, nil
	}
	putValues(parsed.NativeRep().Expr(), values)
	wholeNextToPrice(parsed.NativeRep().Expr())
	ast, iss := env.Check(parsed)
	if iss != nil && iss.Err() != nil {
		r.Errors = append(r.Errors, strings.Split(iss.Err().Error(), "\n")[0])
		return r, nil
	}
	r.Returns = ast.OutputType().String()
	if !ast.OutputType().IsExactType(want) {
		r.Errors = append(r.Errors, fmt.Sprintf("a %s must return %s, and this returns %s", kind, want, ast.OutputType()))
	}
	inputs := map[string]bool{}
	reads := map[string]*Read{}
	celast.PostOrderVisit(ast.NativeRep().Expr(), celast.NewExprVisitor(func(e celast.Expr) {
		r.Nodes++
		if e.Kind() == celast.IdentKind && tradeNames[e.AsIdent()] {
			r.Trade = true
		}
		if e.Kind() != celast.CallKind {
			return
		}
		c := e.AsCall()
		name, args := c.FunctionName(), c.Args()
		if name == "data" || name == "quote" {
			text := make([]string, len(args))
			for i, a := range args {
				v, ok := literalString(a)
				if !ok {
					r.Errors = append(r.Errors, name+": what it reads must be written out, in quotes")
				}
				text[i] = v
			}
			if name == "data" && len(text) == 2 {
				reads["data:"+text[0]+":"+text[1]] = &Read{Kind: "data", Role: text[0], Field: text[1]}
			}
			if name == "quote" && len(text) == 1 {
				if text[0] != "bid" && text[0] != "ask" {
					r.Errors = append(r.Errors, `quote: it reads "bid" or "ask"`)
				}
				reads["quote"] = &Read{Kind: "quote"}
			}
			return
		}
		// Another interval is named first, as close("1d", 0). It keeps a reach of its own.
		interval := ""
		if len(args) > 0 && args[0].Kind() == celast.LiteralKind {
			if v, ok := literalString(args[0]); ok {
				interval, args = v, args[1:]
				if !intervalShape.MatchString(interval) {
					r.Errors = append(r.Errors, fmt.Sprintf("%s: %q isn't an interval", name, interval))
				}
			}
		} else if len(args) > 0 && (name == "highest" || name == "lowest" || name == "sma" || name == "ema") && len(args) == 4 {
			r.Errors = append(r.Errors, name+": the interval must be written out, in quotes")
			return
		}
		reach := func(n int) {
			if interval == "" {
				r.WarmUp = max(r.WarmUp, n)
				return
			}
			read := reads["bars:"+interval]
			if read == nil {
				read = &Read{Kind: "bars", Interval: interval}
				reads["bars:"+interval] = read
			}
			read.Reach = max(read.Reach, n)
		}
		// Every offset and length is a fixed whole number, so how far back a block reads is known
		// before it runs, and nothing can reach past the bar that just closed.
		need := func(i int, min int64, what string) int64 {
			v, ok := literalInt(args[i])
			if !ok || v < min || v > maxLookback {
				r.Errors = append(r.Errors, fmt.Sprintf("%s: %s must be a fixed whole number from %d to %d", name, what, min, maxLookback))
				return 0
			}
			return v
		}
		_, isBar := fieldOf[name]
		switch {
		case isBar:
			k := need(0, 0, "the bars back")
			inputs[name] = true
			reach(int(k) + 1)
		case name == "highest" || name == "lowest" || name == "sma" || name == "ema":
			n, skip := need(1, 1, "the length"), need(2, 0, "the bars skipped")
			if args[0].Kind() != celast.IdentKind {
				r.Errors = append(r.Errors, name+": the series must be named, such as high")
			} else {
				inputs[args[0].AsIdent()] = true
			}
			if name == "ema" {
				n *= emaSpan // an average of everything before it, cut to a window every run has
			}
			reach(int(n + skip))
		case name == "rsi":
			n := need(0, 1, "the length")
			inputs["close"] = true
			reach(int(n) + 1)
		case name == "atr":
			n := need(0, 1, "the length")
			inputs["high"], inputs["low"], inputs["close"] = true, true, true
			reach(int(n) + 1)
		}
	}))
	if r.Nodes > maxNodes {
		r.Errors = append(r.Errors, fmt.Sprintf("too big: %d parts, at most %d", r.Nodes, maxNodes))
	}
	if est, err := env.EstimateCost(ast, noEstimates{}); err == nil {
		r.Cost = []uint64{est.Min, est.Max}
	}
	for k := range inputs {
		r.Inputs = append(r.Inputs, k)
	}
	sort.Strings(r.Inputs)
	keys := make([]string, 0, len(reads))
	for k := range reads {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		r.Reads = append(r.Reads, *reads[k])
	}
	r.OK = len(r.Errors) == 0
	return r, ast
}

// The answer for the last bar given. Too few bars for the warm-up is unknown, never false.
type Answer struct {
	Check   Report `json:"check"`
	Value   any    `json:"value,omitempty"`
	Unknown string `json:"unknown,omitempty"`
}

var seriesNames = map[string]any{"open": "open", "high": "high", "low": "low", "close": "close", "volume": "volume"}

func evaluate(envs Envs, kind, src string, given []Bar, vars map[string]any, in Inputs) Answer {
	r, ast := check(envs, kind, src, in.Values)
	a := Answer{Check: r}
	if !r.OK {
		a.Unknown = "the block doesn't pass its checks"
		return a
	}
	if len(given) < r.WarmUp {
		a.Unknown = fmt.Sprintf("it needs %d bars and was given %d", r.WarmUp, len(given))
		return a
	}
	prg, err := envs[kind].Program(ast, cel.CostLimit(costLimit))
	if err != nil {
		a.Unknown = err.Error()
		return a
	}
	seen := map[string]any{}
	for k, v := range seriesNames {
		seen[k] = v
	}
	for k, v := range vars {
		seen[k] = v
	}
	bars = given
	done := in.use()
	out, _, err := prg.Eval(seen)
	done()
	bars = nil
	if err != nil {
		a.Unknown = err.Error()
		return a
	}
	a.Value = out.Value()
	return a
}
