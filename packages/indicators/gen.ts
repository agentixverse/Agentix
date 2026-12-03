import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const PKG = resolve(import.meta.dir);
const THREAD_DIR = join(ROOT, "threads/indicators");

function findTaFuncApiXml(): string {
  const registryRoot = join(homedir(), ".cargo/registry/src");
  for (const idx of readdirSync(registryRoot)) {
    const candidate = join(registryRoot, idx, "ta-lib-0.8.3/src/ta_func_api.xml");
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("Could not find ta-lib-0.8.3/src/ta_func_api.xml in ~/.cargo/registry/src");
}

function unescapeXml(s: string): string {
  return s
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function tag(block: string, name: string): string | undefined {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? unescapeXml(m[1]!.trim()) : undefined;
}

function allTags(block: string, name: string): string[] {
  return [...block.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);
}

function toSnake(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function camelToSnake(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function reqFieldName(type: string, name: string): string {
  switch (name) {
    case "Open":
      return "open";
    case "High":
      return "high";
    case "Low":
      return "low";
    case "Close":
      return "close";
    case "Volume":
      return "volume";
    case "inReal":
      return "real";
    case "inReal0":
      return "real0";
    case "inReal1":
      return "real1";
    case "inPeriods":
      return "periods";
    default:
      throw new Error(`Unknown required input: ${type}:${name}`);
  }
}

function outFieldName(abbr: string, rawName: string): string {
  let s = rawName;
  if (s.startsWith("outReal")) s = s.slice("outReal".length);
  else if (s.startsWith("out")) s = s.slice("out".length);

  for (const prefix of ["MACD", "KST", "KVO", "SMI", "HA"]) {
    if ((abbr.startsWith(prefix) || abbr === prefix) && s.startsWith(prefix) && s.length > prefix.length) {
      s = s.slice(prefix.length);
      break;
    }
  }
  return camelToSnake(s);
}

const MA_NAMES: Record<string, string> = {
  "0": "sma",
  "1": "ema",
  "2": "wma",
  "3": "dema",
  "4": "tema",
  "5": "trima",
  "6": "kama",
  "7": "mama",
  "8": "t3",
  "9": "hma",
  "12": "zlema",
  "13": "rma",
  "14": "vidya",
  "15": "alma",
};

const MA_ENUM = ["sma", "ema", "wma", "dema", "tema", "trima", "kama", "mama", "t3", "hma", "zlema", "rma", "vidya", "alma"];

type ReqInput = { field: string };
type OptInput =
  | { field: string; kind: "Integer"; min: number; max: number; def: number; desc: string }
  | { field: string; kind: "Double"; min: number; max: number; def: number; desc: string }
  | { field: string; kind: "MA Type"; def: string; desc: string };
type OutArg = { field: string; isInt: boolean };

type FuncSpec = {
  abbr: string;
  tool: string;
  desc: string;
  group: string;
  unstable: boolean;
  reqs: ReqInput[];
  opts: OptInput[];
  outs: OutArg[];
};

function parseFunctions(xml: string): FuncSpec[] {
  const blocks = xml.split("<FinancialFunction>").slice(1);
  return blocks.map((block) => {
    const abbr = tag(block, "Abbreviation")!;
    const tool = abbr.toLowerCase();
    if (!/^[a-z_][a-z0-9_]*$/.test(tool)) throw new Error(`Invalid tool name: ${tool}`);
    const desc = tag(block, "ShortDescription") ?? abbr;
    const group = tag(block, "GroupId") ?? "";
    const flags = allTags(tag(block, "Flags") ?? "", "Flag");
    const unstable = flags.includes("Unstable Period");

    const reqBlock = tag(block, "RequiredInputArguments") ?? "";
    const reqs: ReqInput[] = allTags(reqBlock, "RequiredInputArgument").map((r) => ({
      field: reqFieldName(tag(r, "Type")!, tag(r, "Name")!),
    }));

    const optBlock = tag(block, "OptionalInputArguments") ?? "";
    const opts: OptInput[] = allTags(optBlock, "OptionalInputArgument").map((o) => {
      const name = tag(o, "Name")!;
      const field = toSnake(name);
      const kind = tag(o, "Type")!;
      const oDesc = tag(o, "ShortDescription") ?? name;
      const defRaw = tag(o, "DefaultValue")!;
      if (kind === "MA Type") {
        const def = MA_NAMES[defRaw];
        if (!def) throw new Error(`Unknown MA Type default ${defRaw} on ${abbr}`);
        return { field, kind: "MA Type", def, desc: oDesc };
      }
      const min = Number(tag(o, "Minimum")!);
      const max = Number(tag(o, "Maximum")!);
      const def = Number(defRaw);
      if (kind === "Integer" || kind === "Double") {
        return { field, kind, min, max, def, desc: oDesc };
      }
      throw new Error(`Unknown option kind ${kind} on ${abbr}`);
    });

    const outBlock = tag(block, "OutputArguments") ?? "";
    const outs: OutArg[] = allTags(outBlock, "OutputArgument").map((o) => ({
      field: outFieldName(abbr, tag(o, "Name")!),
      isInt: tag(o, "Type")! === "Integer Array",
    }));

    return { abbr, tool, desc, group, unstable, reqs, opts, outs };
  });
}

function formatRustFloat(n: number): string {
  const s = String(n);
  return s.includes(".") || s.includes("e") || s.includes("E") ? `${s}_f64` : `${s}.0_f64`;
}

function buildAgxJson(funcs: FuncSpec[], lookbacks: Record<string, number>): string {
  const tools: Record<string, unknown> = {};
  for (const f of funcs) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const r of f.reqs) {
      properties[r.field] = {
        type: "array",
        items: { type: "number" },
        minItems: 1,
      };
      required.push(r.field);
    }
    for (const o of f.opts) {
      if (o.kind === "MA Type") {
        properties[o.field] = {
          type: "string",
          enum: MA_ENUM,
          default: o.def,
          description: o.desc,
        };
      } else if (o.kind === "Integer") {
        properties[o.field] = {
          type: "integer",
          minimum: o.min,
          maximum: o.max,
          default: o.def,
          description: o.desc,
        };
      } else {
        properties[o.field] = {
          type: "number",
          minimum: o.min,
          maximum: o.max,
          default: o.def,
          description: o.desc,
        };
      }
    }

    const lb = lookbacks[f.tool];
    const lbNote = lb !== undefined ? ` Lookback at default options: ${lb} bars (requires at least ${lb + 1} bars).` : " Lookback depends on options.";
    const unstableNote = f.unstable ? " Unstable period (feed 3-5x period for warm-up)." : "";

    const input = {
      type: "object",
      description: `${f.desc}.${lbNote}${unstableNote}`,
      properties,
      required,
      additionalProperties: false,
    };

    let output: unknown;
    if (f.outs.length === 1) {
      output = {
        type: "array",
        items: { type: f.outs[0]!.isInt ? "integer" : "number" },
        maxItems: 1000,
      };
    } else {
      const outProps: Record<string, unknown> = {};
      const outReq: string[] = [];
      for (const out of f.outs) {
        outProps[out.field] = { type: out.isInt ? "integer" : "number" };
        outReq.push(out.field);
      }
      output = {
        type: "array",
        items: {
          type: "object",
          properties: outProps,
          required: outReq,
          additionalProperties: false,
        },
        maxItems: 1000,
      };
    }

    tools[f.tool] = { input, output, pure: true };
  }

  const manifest = {
    name: "indicators",
    version: "1.0.0",
    author: "agentix",
    display_name: "Indicators",
    description: "237 TA-Lib indicators, from RSI to Bollinger Bands, as pure tools.",
    icon: "icon.svg",
    categories: ["indicators"],
    license: "BSD-3-Clause",
    offline: true,
    hosts: [],
    permissions: [],
    capabilities: {},
    tools,
  };
  return JSON.stringify(manifest, null, 2) + "\n";
}

function buildGeneratedRs(funcs: FuncSpec[]): string {
  const lines: string[] = [];
  lines.push("// @generated by packages/indicators/gen.ts from ta-lib 0.8.3 ta_func_api.xml. Do not edit by hand.");
  lines.push("");
  lines.push("use serde_json::{json, Map, Value};");
  lines.push("use ta_lib::{Core, MAType};");
  lines.push("");
  lines.push("pub const TOOL_COUNT: usize = " + funcs.length + ";");
  lines.push("");
  lines.push("fn series(obj: &Map<String, Value>, key: &str) -> Result<Vec<f64>, String> {");
  lines.push('    let arr = obj.get(key).and_then(Value::as_array).ok_or_else(|| format!("missing required array `{key}`"))?;');
  lines.push('    if arr.is_empty() { return Err(format!("`{key}` must not be empty")); }');
  lines.push("    let mut out = Vec::with_capacity(arr.len());");
  lines.push("    // Input arrives newest first (body[0]); TA-Lib reads oldest first.");
  lines.push("    for v in arr.iter().rev() {");
  lines.push('        let n = v.as_f64().ok_or_else(|| format!("`{key}` must contain numbers"))?;');
  lines.push('        if !n.is_finite() { return Err(format!("`{key}` contains non-finite number")); }');
  lines.push("        out.push(n);");
  lines.push("    }");
  lines.push("    Ok(out)");
  lines.push("}");
  lines.push("");
  lines.push("fn opt_i32(obj: &Map<String, Value>, key: &str, default: i32, min: i32, max: i32) -> Result<i32, String> {");
  lines.push("    let Some(v) = obj.get(key) else { return Ok(default); };");
  lines.push('    let n = v.as_i64().ok_or_else(|| format!("`{key}` must be an integer"))?;');
  lines.push('    if n < min as i64 || n > max as i64 { return Err(format!("`{key}` must be between {min} and {max}")); }');
  lines.push("    Ok(n as i32)");
  lines.push("}");
  lines.push("");
  lines.push("fn opt_f64(obj: &Map<String, Value>, key: &str, default: f64, min: f64, max: f64) -> Result<f64, String> {");
  lines.push("    let Some(v) = obj.get(key) else { return Ok(default); };");
  lines.push('    let n = v.as_f64().ok_or_else(|| format!("`{key}` must be a number"))?;');
  lines.push('    if !n.is_finite() || n < min || n > max { return Err(format!("`{key}` must be between {min} and {max}")); }');
  lines.push("    Ok(n)");
  lines.push("}");
  lines.push("");
  lines.push("fn opt_ma(obj: &Map<String, Value>, key: &str, default: MAType) -> Result<MAType, String> {");
  lines.push("    let Some(v) = obj.get(key) else { return Ok(default); };");
  lines.push('    let s = v.as_str().ok_or_else(|| format!("`{key}` must be a string"))?;');
  lines.push("    match s {");
  lines.push('        "sma" => Ok(MAType::SMA),');
  lines.push('        "ema" => Ok(MAType::EMA),');
  lines.push('        "wma" => Ok(MAType::WMA),');
  lines.push('        "dema" => Ok(MAType::DEMA),');
  lines.push('        "tema" => Ok(MAType::TEMA),');
  lines.push('        "trima" => Ok(MAType::TRIMA),');
  lines.push('        "kama" => Ok(MAType::KAMA),');
  lines.push('        "mama" => Ok(MAType::MAMA),');
  lines.push('        "t3" => Ok(MAType::T3),');
  lines.push('        "hma" => Ok(MAType::HMA),');
  lines.push('        "zlema" => Ok(MAType::ZLEMA),');
  lines.push('        "rma" => Ok(MAType::RMA),');
  lines.push('        "vidya" => Ok(MAType::VIDYA),');
  lines.push('        "alma" => Ok(MAType::ALMA),');
  lines.push('        _ => Err(format!("unknown ma_type `{s}`")),');
  lines.push("    }");
  lines.push("}");
  lines.push("");
  lines.push("fn f64_vec_newest_first(buf: &[f64], count: usize, tool: &str) -> Result<Vec<Value>, String> {");
  lines.push("    let mut out = Vec::with_capacity(count);");
  lines.push("    for &v in buf[..count].iter().rev() {");
  lines.push('        if !v.is_finite() { return Err(format!("{tool} produced non-finite value")); }');
  lines.push("        out.push(json!(v));");
  lines.push("    }");
  lines.push("    Ok(out)");
  lines.push("}");
  lines.push("");
  lines.push("pub fn dispatch(tool: &str, input: &Value) -> Result<Value, String> {");
  lines.push('    let obj = input.as_object().ok_or_else(|| "input must be an object".to_string())?;');
  lines.push("    let core = Core::new();");
  lines.push("    match tool {");

  for (const f of funcs) {
    lines.push(`        "${f.tool}" => {`);
    for (const r of f.reqs) {
      lines.push(`            let s_${r.field} = series(obj, "${r.field}")?;`);
    }
    lines.push(`            let n = s_${f.reqs[0]!.field}.len();`);
    for (let i = 1; i < f.reqs.length; i++) {
      const r = f.reqs[i]!;
      lines.push(`            if s_${r.field}.len() != n { return Err("all input series must have the same length".to_string()); }`);
    }
    const optVars: string[] = [];
    for (const o of f.opts) {
      const v = `o_${o.field}`;
      optVars.push(v);
      if (o.kind === "MA Type") {
        lines.push(`            let ${v} = opt_ma(obj, "${o.field}", MAType::${o.def.toUpperCase()})?;`);
      } else if (o.kind === "Integer") {
        lines.push(`            let ${v} = opt_i32(obj, "${o.field}", ${o.def}, ${o.min}, ${o.max})?;`);
      } else {
        lines.push(`            let ${v} = opt_f64(obj, "${o.field}", ${formatRustFloat(o.def)}, ${formatRustFloat(o.min)}, ${formatRustFloat(o.max)})?;`);
      }
    }
    const lbArgs = optVars.join(", ");
    lines.push(`            let lb = core.${f.tool}_lookback(${lbArgs}).map_err(|e| format!("invalid parameters: {e:?}"))?;`);
    lines.push(`            if n <= lb { return Err(format!("too few bars: ${f.tool} needs at least {} bars (lookback {lb}), got {n}", lb + 1)); }`);
    for (const o of f.outs) {
      lines.push(`            let mut out_${o.field} = vec![${o.isInt ? "0_i32" : "0.0_f64"}; n];`);
    }
    const inArgs = f.reqs.map((r) => `&s_${r.field}`).join(", ");
    const outArgs = f.outs.map((o) => `&mut out_${o.field}`).join(", ");
    const callArgs = ["0", "n - 1", inArgs, ...optVars, outArgs].filter(Boolean).join(", ");
    lines.push(`            let range = core.${f.tool}(${callArgs}).map_err(|e| format!("${f.tool} failed: {e:?}"))?;`);
    lines.push(`            if range.count == 0 { return Err(format!("too few bars: ${f.tool} produced no values (lookback {lb}, got {n})")); }`);
    if (f.outs.length === 1) {
      const o = f.outs[0]!;
      if (o.isInt) {
        lines.push(`            let arr: Vec<Value> = out_${o.field}[..range.count].iter().rev().map(|&v| json!(v)).collect();`);
      } else {
        lines.push(`            let arr = f64_vec_newest_first(&out_${o.field}, range.count, "${f.tool}")?;`);
      }
      lines.push("            Ok(Value::Array(arr))");
    } else {
      lines.push("            let mut arr = Vec::with_capacity(range.count);");
      lines.push("            for i in (0..range.count).rev() {");
      for (const o of f.outs) {
        if (!o.isInt) {
          lines.push(`                if !out_${o.field}[i].is_finite() { return Err("${f.tool} produced non-finite value".to_string()); }`);
        }
      }
      lines.push("                let mut item = Map::new();");
      for (const o of f.outs) {
        lines.push(`                item.insert("${o.field}".to_string(), json!(out_${o.field}[i]));`);
      }
      lines.push("                arr.push(Value::Object(item));");
      lines.push("            }");
      lines.push("            Ok(Value::Array(arr))");
    }
    lines.push("        }");
  }

  lines.push('        _ => Err(format!("unknown indicator `{tool}`")),');
  lines.push("    }");
  lines.push("}");
  lines.push("");
  lines.push("pub fn default_lookback(tool: &str) -> Option<usize> {");
  lines.push("    let core = Core::new();");
  lines.push("    match tool {");
  for (const f of funcs) {
    const defs = f.opts
      .map((o) => {
        if (o.kind === "MA Type") return `MAType::${o.def.toUpperCase()}`;
        if (o.kind === "Integer") return `${o.def}`;
        return formatRustFloat(o.def);
      })
      .join(", ");
    lines.push(`        "${f.tool}" => core.${f.tool}_lookback(${defs}).ok(),`);
  }
  lines.push("        _ => None,");
  lines.push("    }");
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

function buildToolsJs(funcs: FuncSpec[]): string {
  const names = funcs.map((f) => f.tool);
  return `// @generated by packages/indicators/gen.ts. Do not edit by hand.\nexport const TOOLS = ${JSON.stringify(names)};\n`;
}

const xmlPath = findTaFuncApiXml();
const xml = readFileSync(xmlPath, "utf8");
const funcs = parseFunctions(xml);

const lookbacksPath = join(PKG, "lookbacks.json");
const lookbacks: Record<string, number> = existsSync(lookbacksPath) ? JSON.parse(readFileSync(lookbacksPath, "utf8")) : {};

const files: [string, string][] = [
  [join(PKG, "src/generated.rs"), buildGeneratedRs(funcs)],
  [join(THREAD_DIR, "agx.json"), buildAgxJson(funcs, lookbacks)],
  [join(THREAD_DIR, "logic/tools.js"), buildToolsJs(funcs)],
];

const checkOnly = process.argv.includes("--check");
if (checkOnly) {
  for (const [path, expected] of files) {
    if (!existsSync(path)) {
      console.error(`Missing generated file: ${path}`);
      process.exit(1);
    }
    const actual = readFileSync(path, "utf8");
    if (actual !== expected) {
      console.error(`Generated file out of date: ${path}`);
      process.exit(1);
    }
  }
  console.log(`All ${files.length} generated files (${funcs.length} tools) match.`);
} else {
  for (const [path, content] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  console.log(`Generated ${funcs.length} tools into ${files.length} files.`);
}
