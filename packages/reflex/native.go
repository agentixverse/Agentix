//go:build !(js && wasm)

/*
The reflex only runs as WebAssembly. Built for this machine, it says how to build it instead;
`go test` uses this build to test the checker and the indicators.

Owns:    —
Offers:  —
Asks:    —
Spec:    packages/reflex/README.md
Status:  built
*/
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "the reflex runs as WebAssembly: build it with ./build.sh")
	os.Exit(1)
}
