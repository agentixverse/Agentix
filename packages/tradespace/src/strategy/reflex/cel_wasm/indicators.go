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

// What else one evaluation can read, each cut to what was known when that bar closed.
type Item struct {
	VisibleAt float64            `json:"visible_at"`
	Fields    map[string]float64 `json:"fields"`
}

var (
	otherBars = map[string][]Bar{}
	dataItems = map[string][]Item{}
	quoteNow  = map[string]float64{}
)

// Inputs is what a block can read beyond its own bars. Values are put into the block before it is
// checked; the rest are read as it runs.
type Inputs struct {
	Values map[string]float64 `json:"values,omitempty"`
	Others map[string][]Bar   `json:"others,omitempty"`
	Data   map[string][]Item  `json:"data,omitempty"`
	Quote  map[string]float64 `json:"quote,omitempty"`
}

func (in Inputs) use() func() {
	otherBars, dataItems, quoteNow = in.Others, in.Data, in.Quote
	return func() { otherBars, dataItems, quoteNow = nil, nil, nil }
}

// Runs a function over another interval's bars: the block names it, as close("1d", 0).
func onInterval(fn func(args ...ref.Val) ref.Val) func(args ...ref.Val) ref.Val {
	return func(args ...ref.Val) ref.Val {
		iv := string(args[0].(types.String))
		given, ok := otherBars[iv]
		if !ok {
			return types.NewErr("no %s bars to read", iv)
		}
		saved := bars
		bars = given
		defer func() { bars = saved }()
		return fn(args[1:]...)
	}
}

// The newest item of a need's data that was visible by now.
func dataField(role, field ref.Val) ref.Val {
	items := dataItems[string(role.(types.String))]
	if len(items) == 0 {
		return types.NewErr("no %s data was visible yet", role)
	}
	v, ok := items[len(items)-1].Fields[string(field.(types.String))]
	if !ok {
		return types.NewErr("the newest %s item has no number called %s", role, field)
	}
	return types.Double(v)
}

func quoteField(side ref.Val) ref.Val {
	v, ok := quoteNow[string(side.(types.String))]
	if !ok {
		return types.NewErr("no %s to read", side)
	}
	return types.Double(v)
}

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

// Bars an ema reads per unit of its length. It reaches back forever by its formula, so it is cut to
// a window every run has, or a longer read would change the answer.
const emaSpan = 3

// The exponential average over a fixed window, started from that window's first bar.
func ema(args ...ref.Val) ref.Val {
	n, skip := int(args[1].(types.Int)), int(args[2].(types.Int))
	f, ok := fieldOf[string(args[0].(types.String))]
	if !ok {
		return types.NewErr("no series %s", args[0])
	}
	from, to := last()-skip-n*emaSpan+1, last()-skip
	if from < 0 {
		return types.NewErr("before the first bar")
	}
	k := 2.0 / float64(n+1)
	v := bars[from][f]
	for i := from + 1; i <= to; i++ {
		v = bars[i][f]*k + v*(1-k)
	}
	return types.Double(v)
}

// The relative strength over n closes, as plain averages of the gains and losses.
func rsi(n ref.Val) ref.Val {
	k := int(n.(types.Int))
	if last()-k < 0 {
		return types.NewErr("before the first bar")
	}
	up, down := 0.0, 0.0
	for i := last() - k + 1; i <= last(); i++ {
		if d := bars[i][4] - bars[i-1][4]; d > 0 {
			up += d
		} else {
			down -= d
		}
	}
	if up+down == 0 {
		return types.Double(50)
	}
	return types.Double(100 * up / (up + down))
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

// What every kind that reads bars can see. A series is named by a string for now.
func barOptions() []cel.EnvOption {
	S, I, D := cel.StringType, cel.IntType, cel.DoubleType
	opts := []cel.EnvOption{cel.CrossTypeNumericComparisons(true),
	}
	for name, field := range fieldOf {
		opts = append(opts,
			cel.Variable(name, S),
			cel.Function(name,
				cel.Overload(name+"_int", []*cel.Type{I}, D, cel.UnaryBinding(barAt(field))),
				cel.Overload(name+"_on_int", []*cel.Type{S, I}, D, cel.FunctionBinding(onInterval(func(a ...ref.Val) ref.Val { return barAt(field)(a[0]) })))))
	}
	unary := func(fn func(ref.Val) ref.Val) func(a ...ref.Val) ref.Val {
		return func(a ...ref.Val) ref.Val { return fn(a[0]) }
	}
	return append(opts,
		cel.Function("highest", cel.Overload("highest_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(highest)), cel.Overload("highest_on_s_i_i", []*cel.Type{S, S, I, I}, D, cel.FunctionBinding(onInterval(highest)))),
		cel.Function("lowest", cel.Overload("lowest_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(lowest)), cel.Overload("lowest_on_s_i_i", []*cel.Type{S, S, I, I}, D, cel.FunctionBinding(onInterval(lowest)))),
		cel.Function("sma", cel.Overload("sma_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(sma)), cel.Overload("sma_on_s_i_i", []*cel.Type{S, S, I, I}, D, cel.FunctionBinding(onInterval(sma)))),
		cel.Function("ema", cel.Overload("ema_s_i_i", []*cel.Type{S, I, I}, D, cel.FunctionBinding(ema)), cel.Overload("ema_on_s_i_i", []*cel.Type{S, S, I, I}, D, cel.FunctionBinding(onInterval(ema)))),
		cel.Function("atr", cel.Overload("atr_i", []*cel.Type{I}, D, cel.UnaryBinding(atr)), cel.Overload("atr_on_i", []*cel.Type{S, I}, D, cel.FunctionBinding(onInterval(unary(atr))))),
		cel.Function("rsi", cel.Overload("rsi_i", []*cel.Type{I}, D, cel.UnaryBinding(rsi)), cel.Overload("rsi_on_i", []*cel.Type{S, I}, D, cel.FunctionBinding(onInterval(unary(rsi))))),
		cel.Function("data", cel.Overload("data_s_s", []*cel.Type{S, S}, D, cel.BinaryBinding(dataField))),
		cel.Function("quote", cel.Overload("quote_s", []*cel.Type{S}, D, cel.UnaryBinding(quoteField))),
	)
}

// Envs says what each kind can see: an auto exit has the trade, and a threshold the sector's facts
// and no bars at all, so a block can only use what its kind is given.
type Envs map[string]*cel.Env

func newEnvs() (Envs, error) {
	bare, err := cel.NewEnv(barOptions()...)
	if err != nil {
		return nil, err
	}
	exit, err := cel.NewEnv(append(barOptions(), cel.Variable("position", cel.DoubleType), cel.Variable("entry_price", cel.DoubleType), cel.Variable("bars_held", cel.IntType))...)
	if err != nil {
		return nil, err
	}
	threshold, err := cel.NewEnv(cel.CrossTypeNumericComparisons(true),
		cel.Variable("open_missions", cel.IntType), cel.Variable("fills", cel.IntType), cel.Variable("realized", cel.MapType(cel.StringType, cel.DoubleType)))
	if err != nil {
		return nil, err
	}
	return Envs{"probe": bare, "condition": bare, "stop": bare, "target": bare, "auto_exit": exit, "threshold": threshold}, nil
}
