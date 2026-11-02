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
Status:  seed from S1; built out in build plan 2.3
*/
package main

import (
	"fmt"
	"sort"
	"strings"

	"cel.dev/cel-go/cel"
	celast "cel.dev/cel-go/common/ast"
	"cel.dev/cel-go/common/cost"
	"cel.dev/cel-go/common/types"
)

// What each kind must return. Kinds that read more than bars (an auto exit's position, a
// threshold's sector facts) arrive with build plan 2.3.
var kindReturns = map[string]*cel.Type{
	"probe":     cel.BoolType,
	"condition": cel.BoolType,
	"stop":      cel.DoubleType,
	"target":    cel.DoubleType,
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

func check(env *cel.Env, kind, src string) (Report, *cel.Ast) {
	r := Report{}
	want, ok := kindReturns[kind]
	if !ok {
		r.Errors = append(r.Errors, "no block kind "+kind)
		return r, nil
	}
	ast, iss := env.Compile(src)
	if iss != nil && iss.Err() != nil {
		r.Errors = append(r.Errors, strings.Split(iss.Err().Error(), "\n")[0])
		return r, nil
	}
	r.Returns = ast.OutputType().String()
	if !ast.OutputType().IsExactType(want) {
		r.Errors = append(r.Errors, fmt.Sprintf("a %s must return %s, and this returns %s", kind, want, ast.OutputType()))
	}
	inputs := map[string]bool{}
	celast.PostOrderVisit(ast.NativeRep().Expr(), celast.NewExprVisitor(func(e celast.Expr) {
		r.Nodes++
		if e.Kind() != celast.CallKind {
			return
		}
		c := e.AsCall()
		name, args := c.FunctionName(), c.Args()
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
			r.WarmUp = max(r.WarmUp, int(k)+1)
		case name == "highest" || name == "lowest" || name == "sma":
			n, skip := need(1, 1, "the length"), need(2, 0, "the bars skipped")
			if args[0].Kind() != celast.IdentKind {
				r.Errors = append(r.Errors, name+": the series must be named, such as high")
			} else {
				inputs[args[0].AsIdent()] = true
			}
			r.WarmUp = max(r.WarmUp, int(n+skip))
		case name == "atr":
			n := need(0, 1, "the length")
			inputs["high"], inputs["low"], inputs["close"] = true, true, true
			r.WarmUp = max(r.WarmUp, int(n)+1)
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

func evaluate(env *cel.Env, kind, src string, given []Bar) Answer {
	r, ast := check(env, kind, src)
	a := Answer{Check: r}
	if !r.OK {
		a.Unknown = "the block doesn't pass its checks"
		return a
	}
	if len(given) < r.WarmUp {
		a.Unknown = fmt.Sprintf("it needs %d bars and was given %d", r.WarmUp, len(given))
		return a
	}
	prg, err := env.Program(ast, cel.CostLimit(costLimit))
	if err != nil {
		a.Unknown = err.Error()
		return a
	}
	bars = given
	out, _, err := prg.Eval(seriesNames)
	bars = nil
	if err != nil {
		a.Unknown = err.Error()
		return a
	}
	a.Value = out.Value()
	return a
}
