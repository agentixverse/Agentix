//go:build js && wasm

/*
The module's face to JS: reflexCheck and reflexEvaluate, set on globalThis once the module has
started, with reflexReady last. Arguments and answers are JSON strings.

Owns:    —
Offers:  reflexCheck(kind, source), reflexEvaluate(kind, source, barsJSON), reflexReady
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
	js.Global().Set("reflexCheck", js.FuncOf(func(_ js.Value, a []js.Value) any {
		r, _ := check(env, a[0].String(), a[1].String())
		return answer(r)
	}))
	js.Global().Set("reflexEvaluate", js.FuncOf(func(_ js.Value, a []js.Value) any {
		var given []Bar
		if err := json.Unmarshal([]byte(a[2].String()), &given); err != nil {
			return answer(Answer{Unknown: "bars: " + err.Error()})
		}
		return answer(evaluate(env, a[0].String(), a[1].String(), given))
	}))
	js.Global().Set("reflexReady", true)
	select {}
}
