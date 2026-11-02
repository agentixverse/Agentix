//go:build js && wasm

/*
The module's face to JS: celCheck and celEvaluate, set on globalThis once the module has started,
with celReady last. Arguments and answers are JSON strings. load.ts is the typed way in.

Owns:    —
Offers:  celCheck(kind, source), celEvaluate(kind, source, barsJSON), celReady
Asks:    Go's wasm_exec.js, which the build copies beside the module
Spec:    docs/threads/bus.mdx#what-runs-in-a-sandbox
Status:  seed from S1; built out in build plan 2.3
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

func main() {
	env, err := newEnv()
	if err != nil {
		panic(err)
	}
	js.Global().Set("celCheck", js.FuncOf(func(_ js.Value, a []js.Value) any {
		r, _ := check(env, a[0].String(), a[1].String())
		return answer(r)
	}))
	js.Global().Set("celEvaluate", js.FuncOf(func(_ js.Value, a []js.Value) any {
		var given []Bar
		if err := json.Unmarshal([]byte(a[2].String()), &given); err != nil {
			return answer(Answer{Unknown: "bars: " + err.Error()})
		}
		return answer(evaluate(env, a[0].String(), a[1].String(), given))
	}))
	js.Global().Set("celReady", true)
	select {}
}
