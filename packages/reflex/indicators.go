/*
The functions a block can call: a bar's field some bars back, and the indicators over a window.
Each reads the bars handed in for one evaluation, up to the bar that has just closed, and nothing
past it.

Owns:    —
Offers:  newEnv
Asks:    —
Was:     services/strategy/invariant-evaluator.ts (blocks as JS, run in workerd)
Spec:    docs/concepts/strategies.mdx#indicators
Spec:    context/build-plan.md (S1: the indicators run inside the module, so nothing crosses to JS per call)
Status:  seed from S1; built out in build plan 2.3
*/
package main

import (
	"math"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/common/types"
	"cel.dev/cel-go/common/types/ref"
)

// A bar as the thread spec gives it: [t, open, high, low, close, volume].
type Bar = [6]float64

var fieldOf = map[string]int{"open": 1, "high": 2, "low": 3, "close": 4, "volume": 5}

// The bars of one evaluation; the last one has just closed.
var bars []Bar

func last() int { return len(bars) - 1 }

func barAt(field int) func(ref.Val) ref.Val {
	return func(k ref.Val) ref.Val {
		i := last() - int(k.(types.Int))
		if i < 0 {
			return types.NewErr("before the first bar")
		}
		return types.Double(bars[i][field])
	}
}

func window(args []ref.Val) (field, from, to int, err ref.Val) {
	f, ok := fieldOf[string(args[0].(types.String))]
	if !ok {
		return 0, 0, 0, types.NewErr("no series %s", args[0])
	}
	n, skip := int(args[1].(types.Int)), int(args[2].(types.Int))
	from, to = last()-skip-n+1, last()-skip
	if from < 0 {
		return 0, 0, 0, types.NewErr("before the first bar")
	}
	return f, from, to, nil
}

func highest(args ...ref.Val) ref.Val {
	f, from, to, err := window(args)
	if err != nil {
		return err
	}
	m := math.Inf(-1)
	for i := from; i <= to; i++ {
		m = math.Max(m, bars[i][f])
	}
	return types.Double(m)
}

func lowest(args ...ref.Val) ref.Val {
	f, from, to, err := window(args)
	if err != nil {
		return err
	}
	m := math.Inf(1)
	for i := from; i <= to; i++ {
		m = math.Min(m, bars[i][f])
	}
	return types.Double(m)
}

func sma(args ...ref.Val) ref.Val {
	f, from, to, err := window(args)
	if err != nil {
		return err
	}
	s := 0.0
	for i := from; i <= to; i++ {
		s += bars[i][f]
	}
	return types.Double(s / float64(to-from+1))
}

// The average true range over n bars: each bar's range, stretched to the previous close.
func atr(n ref.Val) ref.Val {
	k := int(n.(types.Int))
	if last()-k < 0 {
		return types.NewErr("before the first bar")
	}
	s := 0.0
	for i := last() - k + 1; i <= last(); i++ {
		b, p := bars[i], bars[i-1]
		s += math.Max(b[2]-b[3], math.Max(math.Abs(b[2]-p[4]), math.Abs(b[3]-p[4])))
	}
	return types.Double(s / float64(k))
}

// One environment for every kind that reads bars. A series is named by a string for now; build
// plan 2.3 gives it a type of its own.
func newEnv() (*cel.Env, error) {
	S, I, D := cel.StringType, cel.IntType, cel.DoubleType
	opts := []cel.EnvOption{}
	for name, field := range fieldOf {
		opts = append(opts,
			cel.Variable(name, S),
			cel.Function(name, cel.Overload(name+"_int", []*cel.Type{I}, D, cel.UnaryBinding(barAt(field)))))
	}
	opts = append(opts,
		cel.Function("highest", cel.Overload("highest_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(highest))),
		cel.Function("lowest", cel.Overload("lowest_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(lowest))),
		cel.Function("sma", cel.Overload("sma_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(sma))),
		cel.Function("atr", cel.Overload("atr_i", []*cel.Type{I}, D, cel.UnaryBinding(atr))),
	)
	return cel.NewEnv(opts...)
}
