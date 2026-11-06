/*
A whole run's bars and data, held once, and a block over all of them: every bar it fires on, in one
call. The reflex runs once however many costs a test prices, and nothing crosses to JS per bar (S4).

Owns:    —
Offers:  fires, at, Run
Asks:    —
Spec:    docs/concepts/strategies.mdx#a-test
Status:  built (2.4, 2.4b)
*/
package main

import (
	"fmt"
	"sort"

	"cel.dev/cel-go/cel"
)

// How many reasons it keeps. One failure usually fails every bar the same way.
const unknownsKept = 5

type Fires struct {
	Check    Report   `json:"check"`
	Fires    []int    `json:"fires"`
	Unknowns int      `json:"unknowns"`
	Reasons  []string `json:"reasons,omitempty"`
}

// Other intervals' bars, with the length of a bar, so a bar counts only once it has closed.
type OtherBars struct {
	Ms   float64 `json:"ms"`
	Bars []Bar   `json:"bars"`
}

// A run: its own bars, and everything else it can read, each as it became known.
type Run struct {
	Bars   []Bar                `json:"bars"`
	Ms     float64              `json:"ms"`
	Others map[string]OtherBars `json:"others,omitempty"`
	Data   map[string][]Item    `json:"data,omitempty"`
}

// What was known when bar i closed. Nothing past that close can be read, whatever interval it's on.
func (run Run) knownAt(i int, values map[string]float64) Inputs {
	closes := run.Bars[i][0] + run.Ms
	in := Inputs{Values: values, Others: map[string][]Bar{}, Data: map[string][]Item{}}
	for iv, o := range run.Others {
		n := sort.Search(len(o.Bars), func(k int) bool { return o.Bars[k][0]+o.Ms > closes })
		in.Others[iv] = o.Bars[:n]
	}
	for role, items := range run.Data {
		n := sort.Search(len(items), func(k int) bool { return items[k].VisibleAt > closes })
		in.Data[role] = items[:n]
	}
	return in
}

// Every bar a yes-or-no block says yes on. The first warm-up bars have too few behind them, and are
// left out on purpose: a test's bars begin with its warm-up.
func fires(envs Envs, kind, src string, run Run, values map[string]float64) Fires {
	r, ast := check(envs, kind, src, values)
	f := Fires{Check: r, Fires: []int{}}
	if !r.OK {
		f.Unknowns, f.Reasons = len(run.Bars), []string{"the block doesn't pass its checks"}
		return f
	}
	prg, err := envs[kind].Program(ast, cel.CostLimit(costLimit))
	if err != nil {
		f.Unknowns, f.Reasons = len(run.Bars), []string{err.Error()}
		return f
	}
	defer func() { bars = nil }()
	plain := len(r.Reads) == 0
	for i := max(r.WarmUp-1, 0); i < len(run.Bars); i++ {
		bars = run.Bars[:i+1]
		done := func() {}
		if !plain {
			done = run.knownAt(i, values).use()
		}
		out, _, err := prg.Eval(seriesNames)
		done()
		if err != nil {
			f.Unknowns++
			if len(f.Reasons) < unknownsKept {
				f.Reasons = append(f.Reasons, fmt.Sprintf("bar %d: %s", i, err.Error()))
			}
			continue
		}
		if out.Value() == true {
			f.Fires = append(f.Fires, i)
		}
	}
	return f
}

type compiled struct {
	report Report
	prg    cel.Program
	err    string
}

// A block asked bar by bar over a year is checked once, not once per bar.
var programs = map[string]compiled{}

func programFor(envs Envs, kind, src string, values map[string]float64) compiled {
	key := kind + "\x00" + src + "\x00" + fmt.Sprint(values)
	if c, ok := programs[key]; ok {
		return c
	}
	r, ast := check(envs, kind, src, values)
	c := compiled{report: r}
	if !r.OK {
		c.err = "the block doesn't pass its checks"
	} else if prg, err := envs[kind].Program(ast, cel.CostLimit(costLimit)); err != nil {
		c.err = err.Error()
	} else {
		c.prg = prg
	}
	programs[key] = c
	return c
}

// One block on one bar of the run, for what depends on the trade.
func at(envs Envs, kind, src string, run Run, i int, vars map[string]any, values map[string]float64) Answer {
	if i < 0 || i >= len(run.Bars) {
		return Answer{Unknown: fmt.Sprintf("no bar %d", i)}
	}
	c := programFor(envs, kind, src, values)
	a := Answer{Check: c.report}
	if c.err != "" {
		a.Unknown = c.err
		return a
	}
	if i+1 < c.report.WarmUp {
		a.Unknown = fmt.Sprintf("it needs %d bars and was given %d", c.report.WarmUp, i+1)
		return a
	}
	seen := map[string]any{}
	for k, v := range seriesNames {
		seen[k] = v
	}
	for k, v := range vars {
		seen[k] = v
	}
	bars = run.Bars[:i+1]
	done := func() {}
	if len(c.report.Reads) > 0 {
		done = run.knownAt(i, values).use()
	}
	out, _, err := c.prg.Eval(seen)
	done()
	bars = nil
	if err != nil {
		a.Unknown = err.Error()
		return a
	}
	a.Value = out.Value()
	return a
}
