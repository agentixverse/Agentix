//go:build js && wasm

/*
The module's face to JS: celCheck and celEvaluate, set on globalThis once the module has started,
with celReady last. Arguments and answers are JSON strings. load.ts is the typed way in.

Owns:    —
Offers:  celCheck(kind, source, valuesJSON), celEvaluate(kind, source, barsJSON, varsJSON, inputsJSON), celLoad, celFires, celAt, celUnload, celReady
Asks:    Go's wasm_exec.js, which the build copies beside the module
Spec:    docs/threads/bus.mdx#what-runs-in-a-sandbox
Status:  built (2.3)
*/
package main

import (
	"encoding/json"
	"syscall/js"
)

func answer(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// JSON has one kind of number, and CEL two: whole-number variables come back whole.
func whole(vars map[string]any) {
	for _, name := range []string{"bars_held", "open_missions", "fills"} {
		if v, ok := vars[name].(float64); ok {
			vars[name] = int64(v)
		}
	}
}

func valuesOf(a []js.Value, i int) map[string]float64 {
	values := map[string]float64{}
	if len(a) > i && a[i].Type() == js.TypeString {
		_ = json.Unmarshal([]byte(a[i].String()), &values)
	}
	return values
}

func main() {
	envs, err := newEnvs()
	if err != nil {
		panic(err)
	}
	js.Global().Set("celCheck", js.FuncOf(func(_ js.Value, a []js.Value) any {
		r, _ := check(envs, a[0].String(), a[1].String(), valuesOf(a, 2))
		return answer(r)
	}))
	js.Global().Set("celEvaluate", js.FuncOf(func(_ js.Value, a []js.Value) any {
		var given []Bar
		if err := json.Unmarshal([]byte(a[2].String()), &given); err != nil {
			return answer(Answer{Unknown: "bars: " + err.Error()})
		}
		vars := map[string]any{}
		if len(a) > 3 {
			if err := json.Unmarshal([]byte(a[3].String()), &vars); err != nil {
				return answer(Answer{Unknown: "vars: " + err.Error()})
			}
		}
		whole(vars)
		var in Inputs
		if len(a) > 4 && a[4].Type() == js.TypeString {
			if err := json.Unmarshal([]byte(a[4].String()), &in); err != nil {
				return answer(Answer{Unknown: "inputs: " + err.Error()})
			}
		}
		return answer(evaluate(envs, a[0].String(), a[1].String(), given, vars, in))
	}))
	// A run's bars and data, held between calls, so a year crosses from JS once.
	runs := map[string]Run{}
	js.Global().Set("celLoad", js.FuncOf(func(_ js.Value, a []js.Value) any {
		var run Run
		if err := json.Unmarshal([]byte(a[1].String()), &run); err != nil {
			return answer(map[string]string{"error": err.Error()})
		}
		runs[a[0].String()] = run
		return answer(map[string]int{"bars": len(run.Bars)})
	}))
	js.Global().Set("celUnload", js.FuncOf(func(_ js.Value, a []js.Value) any {
		delete(runs, a[0].String())
		return answer(map[string]bool{"ok": true})
	}))
	js.Global().Set("celFires", js.FuncOf(func(_ js.Value, a []js.Value) any {
		return answer(fires(envs, a[1].String(), a[2].String(), runs[a[0].String()], valuesOf(a, 3)))
	}))
	js.Global().Set("celAt", js.FuncOf(func(_ js.Value, a []js.Value) any {
		vars := map[string]any{}
		if err := json.Unmarshal([]byte(a[4].String()), &vars); err != nil {
			return answer(Answer{Unknown: "vars: " + err.Error()})
		}
		whole(vars)
		return answer(at(envs, a[1].String(), a[2].String(), runs[a[0].String()], a[3].Int(), vars, valuesOf(a, 5)))
	}))
	js.Global().Set("celReady", true)
	select {}
}
