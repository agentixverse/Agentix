//go:build !(js && wasm)

/*
cel_wasm only runs as WebAssembly. Built for this machine, it says how to build it instead;
`go test` uses this build to test the checker and the indicators.

Owns:    —
Offers:  —
Asks:    —
Spec:    packages/tradespace/src/strategy/reflex/cel_wasm/README.md
Status:  built
*/
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "cel_wasm runs as WebAssembly: build it with bun run build:cel")
	os.Exit(1)
}
