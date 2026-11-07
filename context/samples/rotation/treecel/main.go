// Real cel-go, the version the reflex uses (v0.33.2), reading a strategy tree. It answers one
// question: can a CEL formula read the tree by place, with `root`, `parent` and `self`?
// Input on stdin: { "root": <tree as maps>, "cases": [{ "expr", "parent", "self" }] }.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"cel.dev/cel-go/cel"
	"cel.dev/cel-go/ext"
)

type Case struct {
	Expr   string         `json:"expr"`
	Parent map[string]any `json:"parent"`
	Self   map[string]any `json:"self"`
}

func main() {
	var in struct {
		Root  map[string]any `json:"root"`
		Cases []Case         `json:"cases"`
	}
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		panic(err)
	}
	env, err := cel.NewEnv(
		cel.Variable("root", cel.DynType),
		cel.Variable("parent", cel.DynType),
		cel.Variable("self", cel.DynType),
		cel.CrossTypeNumericComparisons(true),
		ext.Lists(),
	)
	if err != nil {
		panic(err)
	}
	out := []map[string]any{}
	for _, c := range in.Cases {
		ast, iss := env.Compile(c.Expr)
		if iss.Err() != nil {
			out = append(out, map[string]any{"expr": c.Expr, "error": iss.Err().Error()})
			continue
		}
		prg, _ := env.Program(ast)
		v, _, err := prg.Eval(map[string]any{"root": in.Root, "parent": c.Parent, "self": c.Self})
		if err != nil {
			out = append(out, map[string]any{"expr": c.Expr, "error": err.Error()})
			continue
		}
		out = append(out, map[string]any{"expr": c.Expr, "value": v.Value()})
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	fmt.Println(string(b))
}
