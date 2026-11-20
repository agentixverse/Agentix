/* Made by packages/spec/build.ts from schemas/*.schema.json. Don't edit: run `bun run build` there. */
// Every committed schema, as one object. The runtime reads them from here, so it runs wherever it is bundled,
// the host's browser sandbox among them.
export const SCHEMA_JSON: Readonly<Record<string, Record<string, unknown>>> = {
  "assets": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "assets.schema.json",
    "$ref": "#/$defs/asset_list",
    "$defs": {
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "block": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "block.schema.json",
    "$ref": "#/$defs/block",
    "$defs": {
      "block": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "logic",
                "description": "`logic`: runs a CEL formula; `true` passes."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "pass": {
                "description": "`true` passes. Left out, it passes when its turn comes and its ask, if any, is answered.",
                "type": "string",
                "minLength": 1
              },
              "asks_scout": {
                "description": "`go`, or the value connection the scout fills.",
                "anyOf": [
                  {
                    "type": "string",
                    "const": "go"
                  },
                  {
                    "type": "string",
                    "pattern": "^[a-z][a-z0-9_]*$",
                    "not": {
                      "enum": [
                        "self",
                        "event"
                      ]
                    },
                    "description": "Lowercase letters, digits and `_`, starting with a letter, and never `self` or `event`."
                  }
                ]
              },
              "asks_user": {
                "description": "Asks you for a go or no-go, in place of the scout.",
                "type": "string",
                "const": "go"
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type"
            ],
            "additionalProperties": false,
            "title": "logic",
            "not": {
              "required": [
                "asks_scout",
                "asks_user"
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "listen",
                "description": "`listen`: reacts when new items arrive on `on`."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "on": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "The connection whose new items it reacts to."
              },
              "pass": {
                "type": "string",
                "minLength": 1,
                "description": "`true` passes."
              },
              "notify": {
                "description": "Tell the scout when it passes.",
                "type": "boolean",
                "const": true
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "on",
              "pass"
            ],
            "additionalProperties": false,
            "title": "listen"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "order",
                "description": "`order`: asks the door to place the mode's order."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "via": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "A `trade` connection. The order's mode and assets come from it."
              },
              "fields": {
                "description": "The spot order's fields, less `assets`, which come from `via`. Each is a value or `{ cel }`; `type` and `side` are values.",
                "$ref": "#/$defs/spot_fields"
              },
              "expect": {
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "enum": [
                    "slippage_bps",
                    "fill_seconds",
                    "unfilled_pct",
                    "stop_resting_seconds",
                    "bar_late_seconds"
                  ]
                },
                "additionalProperties": {
                  "type": "object",
                  "properties": {
                    "normal": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most the measure may be and still be met, in the measure's unit."
                    },
                    "limit": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`."
                    },
                    "on_miss": {
                      "description": "What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.",
                      "type": "string",
                      "enum": [
                        "note",
                        "issue",
                        "wake"
                      ]
                    },
                    "runs": {
                      "description": "When drifting too often counts as a miss: `{ \"of\": 20, \"drifted\": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.",
                      "type": "object",
                      "properties": {
                        "of": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        },
                        "drifted": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "of",
                        "drifted"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "normal",
                    "limit"
                  ],
                  "additionalProperties": false,
                  "title": "A range"
                },
                "description": "The ranges this order is measured against, by measure."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "via",
              "fields"
            ],
            "additionalProperties": false,
            "title": "order"
          }
        ],
        "title": "A block",
        "description": "A leaf of the tree: `logic`, `listen` or `order`."
      },
      "spot_fields": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty"
            ],
            "additionalProperties": false,
            "title": "market, by quantity",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "buy",
                "description": "`buy`. Only a buy spends a set amount."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "quote_qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the quote to spend. A market buy only."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "quote_qty"
            ],
            "additionalProperties": false,
            "title": "market, by what to spend"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "limit",
                "description": "Which order this is: `limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "post_only": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "price"
            ],
            "additionalProperties": false,
            "title": "limit",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss",
                "description": "Which order this is: `stop_loss`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "stop_loss"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss_limit",
                "description": "Which order this is: `stop_loss_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "stop_loss_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit",
                "description": "Which order this is: `take_profit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "take_profit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit_limit",
                "description": "Which order this is: `take_profit_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "take_profit_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "sell",
                "description": "`sell`. An oco guards what is held."
              },
              "type": {
                "type": "string",
                "const": "oco",
                "description": "Which order this is: `oco`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "stop_loss",
              "take_profit"
            ],
            "additionalProperties": false,
            "title": "oco"
          }
        ]
      }
    }
  },
  "capabilities": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "capabilities.schema.json",
    "type": "object",
    "properties": {
      "simulated": {
        "description": "`true` means everything this thread says about money is made up. Left out: `false`.",
        "type": "boolean"
      },
      "market_data": {
        "description": "Market data: bars, quotes, depth, marks and funding.",
        "type": "object",
        "properties": {
          "intervals": {
            "description": "Bar intervals: a whole number and `s`, `m`, `h`, `d` or `w`, such as `15m`. No months. Left out: no bars.",
            "type": "array",
            "items": {
              "type": "string",
              "pattern": "^[1-9]\\d*[smhdw]$"
            }
          },
          "history_days": {
            "description": "How many days of past it serves: a whole number, 0 or more. Required with `intervals`.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          },
          "quotes": {
            "description": "It serves quotes. Left out: `false`.",
            "type": "boolean"
          },
          "sized_quotes": {
            "description": "Its quotes depend on the size asked, as a pool's do. Needs `quotes`. Left out: `false`.",
            "type": "boolean"
          },
          "depth": {
            "description": "It serves the order book. Left out: `false`.",
            "type": "boolean"
          },
          "marks": {
            "description": "It serves mark prices. Needs `perp`, `future` or `option`. Left out: `false`.",
            "type": "boolean"
          },
          "funding": {
            "description": "It serves funding rates. Needs `perp`. Left out: `false`.",
            "type": "boolean"
          }
        },
        "additionalProperties": false
      },
      "data": {
        "description": "Data rooms of its own, by topic.",
        "type": "object",
        "properties": {
          "topics": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "type": "string",
                  "pattern": "^[a-z0-9-]+$",
                  "description": "Lowercase letters, digits and `-`."
                },
                "history_days": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 9007199254740991,
                  "description": "How many days of past it serves. `0` means it only exists live."
                },
                "body": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {},
                  "description": "The JSON Schema of each item's body. Required: an untyped topic isn't installed, and every item is checked against it when it is published. Once released, it never changes: a new shape is a new topic."
                }
              },
              "required": [
                "name",
                "history_days",
                "body"
              ],
              "additionalProperties": false
            },
            "description": "At least one topic."
          }
        },
        "required": [
          "topics"
        ],
        "additionalProperties": false
      },
      "instruments": {
        "description": "What it lists as tradable.",
        "type": "object",
        "properties": {
          "kinds": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "spot",
                "perp",
                "future",
                "option",
                "pool",
                "outcome"
              ]
            },
            "description": "At least one of `spot`, `perp`, `future`, `option`, `pool`, `outcome`."
          }
        },
        "required": [
          "kinds"
        ],
        "additionalProperties": false
      },
      "trade": {
        "description": "One key per mode, at least one built mode (`spot` today). Anything else under a mode is what [that mode's spec](/modes/overview) says, and is checked by that mode.",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {
          "type": "object",
          "properties": {
            "order_types": {
              "minItems": 1,
              "type": "array",
              "items": {
                "type": "string",
                "minLength": 1
              },
              "description": "`market`, and any other type the mode's order lists. For `spot`: [the seven types](/reference/modes/spot/overview#what-each-type-needs)."
            },
            "brackets": {
              "description": "Its venue places attachments itself. Left out: `false`.",
              "type": "boolean"
            }
          },
          "required": [
            "order_types"
          ],
          "additionalProperties": {}
        }
      },
      "statement": {
        "description": "It says what the account holds.",
        "type": "object",
        "properties": {
          "lines": {
            "description": "The statement lists each movement, such as a deposit, a trade or a fee. Left out: `false`.",
            "type": "boolean"
          },
          "positions": {
            "description": "It lists the positions the account holds. Left out: `false`.",
            "type": "boolean"
          },
          "fees": {
            "description": "It gives the account's fee rates. Left out: `false`.",
            "type": "boolean"
          }
        },
        "additionalProperties": false
      },
      "transfer": {
        "description": "It moves money out, only through the door.",
        "type": "object",
        "properties": {
          "assets": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "pattern": "^[a-z0-9_-]+:[^*\\s]+$"
            },
            "description": "At least one asset by its full name. No wildcard."
          }
        },
        "required": [
          "assets"
        ],
        "additionalProperties": false
      },
      "sign": {
        "description": "It signs with the wallet.",
        "type": "object",
        "properties": {
          "chains": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "pattern": "^[a-z0-9-]+:[a-zA-Z0-9-]+$"
            },
            "description": "At least one chain, named the [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) way, such as `eip155:1` for Ethereum."
          },
          "standards": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "eip1559",
                "eip712",
                "eip191",
                "solana"
              ]
            },
            "description": "At least one of `eip1559`, `eip712`, `eip191`, `solana`."
          }
        },
        "required": [
          "chains",
          "standards"
        ],
        "additionalProperties": false
      },
      "credentials": {
        "description": "The secrets it needs from the user.",
        "type": "object",
        "properties": {
          "kinds": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "api_key",
                "cookie",
                "oauth_token"
              ]
            },
            "description": "At least one of `api_key`, `cookie`, `oauth_token`."
          }
        },
        "required": [
          "kinds"
        ],
        "additionalProperties": false
      }
    },
    "additionalProperties": false
  },
  "composer.answer": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.answer.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "answer": {
            "type": "string",
            "const": "idle",
            "description": "Nothing is waiting: the host waits for the next event."
          }
        },
        "required": [
          "answer"
        ],
        "additionalProperties": false,
        "title": "idle"
      },
      {
        "type": "object",
        "properties": {
          "answer": {
            "type": "string",
            "const": "gather",
            "description": "It needs these tool answers: the host calls the tools, then calls `answer`."
          },
          "event": {
            "type": "string",
            "description": "The id of the event this cycle is taking, the same id its asks are made from. The host writes each answer it gathered against it, so a replay can find it."
          },
          "calls": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "connection": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The function connection asking."
                },
                "tool": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The tool's name, such as `indicators.sma`."
                },
                "input": {
                  "description": "The input, or `{ jobs }`."
                },
                "deadline_ms": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991,
                  "description": "How long to wait for the answer."
                }
              },
              "required": [
                "connection",
                "tool",
                "input",
                "deadline_ms"
              ],
              "additionalProperties": false
            },
            "description": "The calls to make."
          }
        },
        "required": [
          "answer",
          "event",
          "calls"
        ],
        "additionalProperties": false,
        "title": "gather"
      },
      {
        "type": "object",
        "properties": {
          "answer": {
            "type": "string",
            "const": "commit",
            "description": "Save this, then send that: the host saves, sends, then calls `next`."
          },
          "save": {
            "description": "What to save, in one write: every mission's states and stores, the last item posted per connection, the outbox still to send. The host doesn't read inside it."
          },
          "outbox": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A hash of the mission, the block's address, the event's id and the try."
                },
                "mission": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991,
                  "description": "The mission that asked."
                },
                "block": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The block's number, or `-` for a journal entry no block made."
                },
                "to": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The connection that carries this ask (a trade connection, `scout`, or `journal`)."
                },
                "body": {
                  "description": "The order, the message, or the entry."
                }
              },
              "required": [
                "id",
                "mission",
                "block",
                "to",
                "body"
              ],
              "additionalProperties": false
            },
            "description": "What to send once it is saved."
          },
          "trace": {
            "type": "object",
            "properties": {
              "event": {
                "type": "string",
                "minLength": 1,
                "description": "The event this cycle took."
              },
              "lines": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "mission": {
                      "type": "integer",
                      "minimum": -9007199254740991,
                      "maximum": 9007199254740991,
                      "description": "The mission the block is in."
                    },
                    "block": {
                      "type": "string",
                      "minLength": 1,
                      "description": "The block's number."
                    },
                    "from": {
                      "type": "string",
                      "enum": [
                        "idle",
                        "listening",
                        "waiting",
                        "passed",
                        "spent",
                        "locked",
                        "failed"
                      ],
                      "title": "block state",
                      "description": "Its state when the cycle began."
                    },
                    "to": {
                      "type": "string",
                      "enum": [
                        "idle",
                        "listening",
                        "waiting",
                        "passed",
                        "spent",
                        "locked",
                        "failed"
                      ],
                      "title": "block state",
                      "description": "Its state when the cycle committed."
                    }
                  },
                  "required": [
                    "mission",
                    "block",
                    "from",
                    "to"
                  ],
                  "additionalProperties": false
                },
                "description": "One line for each block that moved in this cycle, in mission order and then tree order."
              },
              "notes": {
                "type": "array",
                "items": {
                  "type": "string"
                },
                "description": "What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say."
              }
            },
            "required": [
              "event",
              "lines",
              "notes"
            ],
            "additionalProperties": false,
            "title": "The trace of a cycle",
            "description": "The cycle's trace."
          },
          "close_failed": {
            "description": "The closes that failed three times in this cycle, for the host to raise as the kill `close_failed`. Left out when none failed.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "mission": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991,
                  "description": "The mission whose close failed."
                },
                "block": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The `if` that asked for the close."
                },
                "ask": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The id of the third try that failed. The close stays open in the mission's save."
                },
                "tries": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991,
                  "description": "How many tries were made: three."
                },
                "reason": {
                  "type": "string",
                  "description": "The door's reason for the last failure, or its status."
                }
              },
              "required": [
                "mission",
                "block",
                "ask",
                "tries",
                "reason"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "answer",
          "save",
          "outbox",
          "trace"
        ],
        "additionalProperties": false,
        "title": "commit",
        "description": "Save this, then send that."
      },
      {
        "type": "object",
        "properties": {
          "answer": {
            "type": "string",
            "const": "refused",
            "description": "The commit is over the host's limit on one write, so nothing is saved or sent. The host stops the strategy with the error named here; a restart resumes from the last save."
          },
          "error": {
            "type": "string",
            "const": "commit_too_large",
            "description": "The named error."
          },
          "reason": {
            "type": "string",
            "minLength": 1,
            "description": "What is over, in words."
          },
          "bytes": {
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991,
            "description": "The save's size, in bytes, as the host counts a write."
          },
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991,
            "description": "The most one write holds, in bytes: 134,217,728 (128 MiB)."
          }
        },
        "required": [
          "answer",
          "error",
          "reason",
          "bytes",
          "limit"
        ],
        "additionalProperties": false,
        "title": "refused"
      }
    ],
    "title": "An answer",
    "description": "Idle, gather these tool answers, save this and then send that, or refuse a commit too large to save."
  },
  "composer.answers": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.answers.schema.json",
    "type": "object",
    "properties": {
      "answers": {
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "object",
              "properties": {
                "connection": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The function connection that asked."
                },
                "answered_at": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991,
                  "description": "Milliseconds since the epoch: when the answer arrived, in the same clock as an item's time."
                },
                "output": {
                  "description": "The tool's output."
                }
              },
              "required": [
                "connection",
                "answered_at",
                "output"
              ],
              "additionalProperties": false
            },
            {
              "type": "object",
              "properties": {
                "connection": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The function connection that asked."
                },
                "answered_at": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991,
                  "description": "Milliseconds since the epoch: when the answer arrived, in the same clock as an item's time."
                },
                "error": {
                  "type": "object",
                  "properties": {
                    "kind": {
                      "type": "string",
                      "minLength": 1
                    },
                    "message": {
                      "type": "string"
                    }
                  },
                  "required": [
                    "kind",
                    "message"
                  ],
                  "additionalProperties": false,
                  "description": "The tool's error, in place of an output."
                }
              },
              "required": [
                "connection",
                "answered_at",
                "error"
              ],
              "additionalProperties": false
            }
          ]
        },
        "description": "One answer for each call of the gather answer. A call with no answer is one that gave none."
      }
    },
    "required": [
      "answers"
    ],
    "additionalProperties": false,
    "title": "The tool answers",
    "description": "The answers to a gather answer's calls."
  },
  "composer.check": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.check.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "passed": {
            "type": "boolean",
            "const": true,
            "description": "The file passed every check."
          },
          "names": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {}
            },
            "description": "Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name))."
          },
          "file": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "The file as it is saved: as given, with the scout, the journal and the mission written into `connections` under their fixed names where it didn't have them ([the data plane](/reference/composer/data-plane#rules), rule 1)."
          }
        },
        "required": [
          "passed",
          "names",
          "file"
        ],
        "additionalProperties": false,
        "title": "passed"
      },
      {
        "type": "object",
        "properties": {
          "passed": {
            "type": "boolean",
            "const": false,
            "description": "Refused."
          },
          "refusals": {
            "minItems": 1,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "block": {
                  "anyOf": [
                    {
                      "type": "string",
                      "pattern": "^[0-9]+[a-z]?([.\\u00B7][0-9]+[a-z]?)*$"
                    },
                    {
                      "type": "null"
                    }
                  ],
                  "description": "The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top."
                },
                "pointer": {
                  "type": "string",
                  "description": "A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`."
                },
                "code": {
                  "type": "string",
                  "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$",
                  "description": "A stable code for the cause, listed on /reference/composer/codes."
                },
                "reason": {
                  "type": "string",
                  "minLength": 1,
                  "description": "Why, in plain words."
                }
              },
              "required": [
                "block",
                "pointer",
                "code",
                "reason"
              ],
              "additionalProperties": false
            },
            "description": "Every refusal, each with its block's number and the reason."
          }
        },
        "required": [
          "passed",
          "refusals"
        ],
        "additionalProperties": false,
        "title": "refused"
      }
    ],
    "title": "What check gives back",
    "description": "Passed, or every refusal with its block's number and the reason."
  },
  "composer.commit": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.commit.schema.json",
    "type": "object",
    "properties": {
      "answer": {
        "type": "string",
        "const": "commit",
        "description": "Save this, then send that: the host saves, sends, then calls `next`."
      },
      "save": {
        "description": "What to save, in one write: every mission's states and stores, the last item posted per connection, the outbox still to send. The host doesn't read inside it."
      },
      "outbox": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string",
              "minLength": 1,
              "description": "A hash of the mission, the block's address, the event's id and the try."
            },
            "mission": {
              "type": "integer",
              "minimum": -9007199254740991,
              "maximum": 9007199254740991,
              "description": "The mission that asked."
            },
            "block": {
              "type": "string",
              "minLength": 1,
              "description": "The block's number, or `-` for a journal entry no block made."
            },
            "to": {
              "type": "string",
              "minLength": 1,
              "description": "The connection that carries this ask (a trade connection, `scout`, or `journal`)."
            },
            "body": {
              "description": "The order, the message, or the entry. An `if`'s close (if rule 4) has the shape `close`.",
              "anyOf": [
                {
                  "$ref": "#/$defs/close"
                },
                {
                  "not": {
                    "required": [
                      "close"
                    ]
                  }
                }
              ]
            },
            "block_id": {
              "type": "string",
              "minLength": 1,
              "description": "The block's stable id, when a block made this entry."
            }
          },
          "required": [
            "id",
            "mission",
            "block",
            "to",
            "body"
          ],
          "additionalProperties": false
        },
        "description": "What to send once it is saved."
      },
      "trace": {
        "type": "object",
        "properties": {
          "event": {
            "type": "string",
            "minLength": 1,
            "description": "The event this cycle took."
          },
          "lines": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "mission": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991,
                  "description": "The mission the block is in."
                },
                "block": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The block's number."
                },
                "from": {
                  "type": "string",
                  "enum": [
                    "idle",
                    "listening",
                    "waiting",
                    "passed",
                    "spent",
                    "locked",
                    "failed"
                  ],
                  "title": "block state",
                  "description": "Its state when the cycle began."
                },
                "to": {
                  "type": "string",
                  "enum": [
                    "idle",
                    "listening",
                    "waiting",
                    "passed",
                    "spent",
                    "locked",
                    "failed"
                  ],
                  "title": "block state",
                  "description": "Its state when the cycle committed."
                },
                "id": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The block's stable id."
                },
                "coin": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The coin word when the block is in a copy."
                }
              },
              "required": [
                "mission",
                "block",
                "from",
                "to"
              ],
              "additionalProperties": false
            },
            "description": "One line for each block that moved in this cycle, in mission order and then tree order."
          },
          "notes": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say."
          }
        },
        "required": [
          "event",
          "lines",
          "notes"
        ],
        "additionalProperties": false,
        "title": "The trace of a cycle",
        "description": "The cycle's trace."
      },
      "close_failed": {
        "description": "The closes that failed three times in this cycle, for the host to raise as the kill `close_failed`. Left out when none failed.",
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "mission": {
              "type": "integer",
              "minimum": -9007199254740991,
              "maximum": 9007199254740991,
              "description": "The mission whose close failed."
            },
            "block": {
              "type": "string",
              "minLength": 1,
              "description": "The `if` that asked for the close."
            },
            "ask": {
              "type": "string",
              "minLength": 1,
              "description": "The id of the third try that failed. The close stays open in the mission's save."
            },
            "tries": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991,
              "description": "How many tries were made: three."
            },
            "reason": {
              "type": "string",
              "description": "The door's reason for the last failure, or its status."
            }
          },
          "required": [
            "mission",
            "block",
            "ask",
            "tries",
            "reason"
          ],
          "additionalProperties": false
        }
      }
    },
    "required": [
      "answer",
      "save",
      "outbox",
      "trace"
    ],
    "additionalProperties": false,
    "title": "commit",
    "description": "Save this, then send that.",
    "$defs": {
      "close": {
        "type": "object",
        "description": "A close an `if` asks the door for when its branch switches while the old branch holds a trade (if rule 4): one per coin the branch holds.",
        "properties": {
          "close": {
            "type": "string",
            "description": "The number of the branch whose trades it closes."
          },
          "sell": {
            "const": "everything it holds",
            "description": "It sells everything those trades hold."
          },
          "trades": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "The trades it closes: the ids the door gave the branch's order blocks on this coin, still open. Empty when the door gave no id."
          },
          "coin": {
            "description": "The copy's assets, when the branch is inside an `each`."
          }
        },
        "required": [
          "close",
          "sell",
          "trades"
        ],
        "additionalProperties": false
      }
    }
  },
  "composer.door-answer": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.door-answer.schema.json",
    "title": "The composer's door answer",
    "description": "The envelope a trade connection gives on its answer side, newest item first.",
    "type": "object",
    "properties": {
      "body": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "ask": {
              "type": "string",
              "minLength": 1
            },
            "status": {
              "type": "string",
              "enum": [
                "refused",
                "sent",
                "unknown",
                "resting",
                "done",
                "failed"
              ]
            },
            "filled": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            },
            "trade": {
              "type": "string",
              "minLength": 1,
              "description": "The trade the action belongs to: an entry's own id, or the trade a sell closed. The composer records it (overview rule 6)."
            }
          },
          "required": [
            "ask",
            "status"
          ],
          "additionalProperties": false
        }
      },
      "as_of": {
        "type": "number"
      },
      "age": {
        "type": "number"
      }
    },
    "required": [
      "body",
      "as_of",
      "age"
    ],
    "additionalProperties": false
  },
  "composer.event": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.event.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "data",
            "description": "From a room: its newest list, or its error."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The event's id. An ask's id is made from it (runtime rule 8)."
          },
          "room": {
            "type": "string",
            "minLength": 1,
            "description": "The room's name."
          },
          "body": {
            "description": "The room's newest-first list of items, index 0 the latest.",
            "type": "array"
          },
          "time": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Milliseconds since the epoch."
          },
          "visible_at": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Milliseconds since the epoch, when it differs from time."
          },
          "error": {
            "description": "The thread's error, in place of body.",
            "type": "object",
            "properties": {
              "kind": {
                "type": "string"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "kind",
              "message"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "kind",
          "id",
          "room"
        ],
        "additionalProperties": false,
        "title": "data"
      },
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "connection",
            "description": "From a connection: a door answer, a scout tool call, or a mission event."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The event's id."
          },
          "connection": {
            "type": "string",
            "minLength": 1,
            "description": "The connection that carries this message (a trade connection, `scout`, or `mission`)."
          },
          "way": {
            "type": "string",
            "const": "in"
          },
          "time": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Milliseconds since the epoch."
          },
          "body": {
            "description": "The message body."
          },
          "error": {
            "description": "The thread's error, in place of body.",
            "type": "object",
            "properties": {
              "kind": {
                "type": "string"
              },
              "message": {
                "type": "string"
              },
              "code": {
                "type": "string"
              },
              "ask": {
                "type": "string"
              }
            },
            "required": [
              "kind",
              "message"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "kind",
          "id",
          "connection"
        ],
        "additionalProperties": false,
        "title": "connection"
      },
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "clock",
            "description": "From a clock room: a tick."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The event's id. An ask's id is made from it (runtime rule 8)."
          },
          "room": {
            "type": "string",
            "pattern": "^clock\\.[0-9]+[smhdw]$",
            "description": "The clock room, such as `clock.1s`."
          },
          "time": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "The boundary the tick ended on."
          }
        },
        "required": [
          "kind",
          "id",
          "room",
          "time"
        ],
        "additionalProperties": false,
        "title": "clock"
      },
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "scout_state"
          },
          "id": {
            "type": "string",
            "minLength": 1
          },
          "scout_down": {
            "type": "boolean",
            "description": "Whether the scout is unavailable; the newest state is read at the start of each cycle."
          }
        },
        "required": [
          "kind",
          "id",
          "scout_down"
        ],
        "additionalProperties": false,
        "title": "scout_state"
      },
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "deployment"
          },
          "id": {
            "type": "string",
            "minLength": 1
          },
          "state": {
            "type": "string",
            "enum": [
              "deployed",
              "paused",
              "winding_down"
            ],
            "description": "The deployment's state; the newest state is read at the start of each cycle."
          }
        },
        "required": [
          "kind",
          "id",
          "state"
        ],
        "additionalProperties": false,
        "title": "deployment"
      },
      {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "edit",
            "description": "From the user, in the app: the same four tools, by hand."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The event's id. An ask's id is made from it (runtime rule 8)."
          },
          "mission": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "The mission it acts in."
          },
          "tool": {
            "type": "string",
            "enum": [
              "select",
              "read",
              "fill",
              "set"
            ],
            "description": "One of the four block tools."
          },
          "input": {
            "description": "The tool's input."
          }
        },
        "required": [
          "kind",
          "id",
          "mission",
          "tool",
          "input"
        ],
        "additionalProperties": false,
        "title": "edit"
      }
    ],
    "title": "An event",
    "description": "Everything that can change a strategy, one at a time."
  },
  "composer.order": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.order.schema.json",
    "title": "The composer's resolved spot order",
    "description": "The shape of a spot order block's fields once its formulas have resolved to values.",
    "$defs": {
      "bracket": {
        "type": "object",
        "properties": {
          "trigger_price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "price": {
            "type": "number",
            "exclusiveMinimum": 0
          }
        },
        "required": [
          "trigger_price"
        ],
        "additionalProperties": false
      }
    },
    "anyOf": [
      {
        "type": "object",
        "title": "market",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "market"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "quote_qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "stop_loss": {
            "$ref": "#/$defs/bracket"
          },
          "take_profit": {
            "$ref": "#/$defs/bracket"
          }
        },
        "required": [
          "side",
          "type"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "limit",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "limit"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "time_in_force": {
            "type": "string",
            "enum": [
              "gtc",
              "ioc",
              "fok"
            ]
          },
          "post_only": {
            "type": "boolean"
          },
          "stop_loss": {
            "$ref": "#/$defs/bracket"
          },
          "take_profit": {
            "$ref": "#/$defs/bracket"
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "price"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "stop_loss",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "stop_loss"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "trigger_price": {
            "type": "number",
            "exclusiveMinimum": 0
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "trigger_price"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "stop_loss_limit",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "stop_loss_limit"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "trigger_price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "time_in_force": {
            "type": "string",
            "enum": [
              "gtc",
              "ioc",
              "fok"
            ]
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "trigger_price",
          "price"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "take_profit",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "take_profit"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "trigger_price": {
            "type": "number",
            "exclusiveMinimum": 0
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "trigger_price"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "take_profit_limit",
        "properties": {
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "type": {
            "type": "string",
            "const": "take_profit_limit"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "trigger_price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "price": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "time_in_force": {
            "type": "string",
            "enum": [
              "gtc",
              "ioc",
              "fok"
            ]
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "trigger_price",
          "price"
        ],
        "additionalProperties": false
      },
      {
        "type": "object",
        "title": "oco",
        "properties": {
          "side": {
            "type": "string",
            "const": "sell"
          },
          "type": {
            "type": "string",
            "const": "oco"
          },
          "qty": {
            "type": "number",
            "exclusiveMinimum": 0
          },
          "stop_loss": {
            "$ref": "#/$defs/bracket"
          },
          "take_profit": {
            "$ref": "#/$defs/bracket"
          }
        },
        "required": [
          "side",
          "type",
          "qty",
          "stop_loss",
          "take_profit"
        ],
        "additionalProperties": false
      }
    ]
  },
  "composer.refusal": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.refusal.schema.json",
    "title": "A refusal",
    "description": "One reason the composer's check refuses a strategy file: the block it names, the JSON Pointer to the part refused, and why. Each entry of composer.check's `refusals` is one of these. Written by hand as JSON Schema, not generated from a zod shape.",
    "type": "object",
    "properties": {
      "block": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^[0-9]+[a-z]?([.\\u00B7][0-9]+[a-z]?)*$"
          },
          {
            "type": "null"
          }
        ],
        "description": "The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top."
      },
      "pointer": {
        "type": "string",
        "description": "A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`. Empty for a file that isn't JSON."
      },
      "code": {
        "type": "string",
        "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$",
        "description": "A stable code for the cause, listed on /reference/composer/codes."
      },
      "reason": {
        "type": "string",
        "minLength": 1,
        "description": "Why, in plain words."
      }
    },
    "required": [
      "block",
      "pointer",
      "code",
      "reason"
    ],
    "additionalProperties": false
  },
  "composer.rooms": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.rooms.schema.json",
    "type": "object",
    "properties": {
      "rooms": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "room": {
              "type": "string",
              "minLength": 1,
              "description": "The room's full name, its assets joined in, such as `market.binance.SOL-USDT.bar.1h`."
            },
            "last": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991,
              "description": "How many items to ask for: the longest any connection on it wants."
            }
          },
          "required": [
            "room",
            "last"
          ],
          "additionalProperties": false
        },
        "description": "Every room to join. `clock.1s` is always among them."
      },
      "refused": {
        "description": "Why the file can't run here, when it can't: a group that runs `each` (6.6b's copies, after spike 3) or a connection that waits `all`. Its rooms are not joined.",
        "type": "array",
        "items": {
          "type": "string",
          "minLength": 1
        }
      }
    },
    "required": [
      "rooms"
    ],
    "additionalProperties": false,
    "title": "The rooms to join",
    "description": "What load gives back."
  },
  "composer.threshold": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.threshold.schema.json",
    "type": "object",
    "properties": {
      "result": {
        "anyOf": [
          {
            "type": "boolean"
          },
          {
            "type": "string",
            "const": "cant_say"
          }
        ],
        "description": "`true`, `false`, or `cant_say` when a fact is missing or the formula errs."
      },
      "reason": {
        "description": "Why it can't say.",
        "type": "string"
      }
    },
    "required": [
      "result"
    ],
    "additionalProperties": false,
    "title": "What threshold gives back",
    "description": "True, false, or can't say."
  },
  "composer.trace": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "composer.trace.schema.json",
    "type": "object",
    "properties": {
      "event": {
        "type": "string",
        "minLength": 1,
        "description": "The event this cycle took."
      },
      "lines": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "mission": {
              "type": "integer",
              "minimum": -9007199254740991,
              "maximum": 9007199254740991,
              "description": "The mission the block is in."
            },
            "block": {
              "type": "string",
              "minLength": 1,
              "description": "The block's number."
            },
            "from": {
              "type": "string",
              "enum": [
                "idle",
                "listening",
                "waiting",
                "passed",
                "spent",
                "locked",
                "failed"
              ],
              "title": "block state",
              "description": "Its state when the cycle began."
            },
            "to": {
              "type": "string",
              "enum": [
                "idle",
                "listening",
                "waiting",
                "passed",
                "spent",
                "locked",
                "failed"
              ],
              "title": "block state",
              "description": "Its state when the cycle committed."
            },
            "id": {
              "type": "string",
              "minLength": 1,
              "description": "The block's stable id."
            },
            "coin": {
              "type": "string",
              "minLength": 1,
              "description": "The coin word when the block is in a copy."
            }
          },
          "required": [
            "mission",
            "block",
            "from",
            "to"
          ],
          "additionalProperties": false
        },
        "description": "One line for each block that moved in this cycle, in mission order and then tree order."
      },
      "notes": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "description": "What the runtime said this cycle: a block that held and why, a group that ended, an answer that came too late, a connection that can't say."
      }
    },
    "required": [
      "event",
      "lines",
      "notes"
    ],
    "additionalProperties": false,
    "title": "The trace of a cycle",
    "description": "The blocks that moved, and what the runtime said, for one event."
  },
  "connection": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "connection.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "value": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "A JSON Schema for the value."
          },
          "set_by": {
            "type": "string",
            "const": "written",
            "description": "Fixed in the file."
          },
          "is": {
            "description": "The value."
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "value",
          "set_by",
          "is"
        ],
        "additionalProperties": false,
        "title": "value, written"
      },
      {
        "type": "object",
        "properties": {
          "value": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "A JSON Schema for the value."
          },
          "set_by": {
            "type": "string",
            "const": "open",
            "description": "Filled by the user or the scout before deploy."
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "value",
          "set_by"
        ],
        "additionalProperties": false,
        "title": "value, open"
      },
      {
        "type": "object",
        "properties": {
          "value": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "A JSON Schema for the value."
          },
          "set_by": {
            "type": "string",
            "const": "scout",
            "description": "Picked by the scout when a block asks, inside the schema's bounds."
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "value",
          "set_by"
        ],
        "additionalProperties": false,
        "title": "value, scout"
      },
      {
        "type": "object",
        "properties": {
          "room": {
            "type": "string",
            "minLength": 1,
            "description": "The room's name, with `{assets}` in place of the list of assets."
          },
          "assets": {
            "description": "The lists of assets, one room per list. At most 1,000.",
            "minItems": 1,
            "maxItems": 1000,
            "type": "array",
            "items": {
              "minItems": 1,
              "type": "array",
              "items": {
                "type": "string",
                "minLength": 1
              },
              "description": "One list of assets, by full name, such as `[binance:SOL, binance:USDT]`."
            }
          },
          "last": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991,
            "description": "How many items it wants. Required."
          },
          "wake": {
            "description": "When its messages wake a block. `each` when left out.",
            "anyOf": [
              {
                "type": "string",
                "const": "each"
              },
              {
                "type": "object",
                "properties": {
                  "every": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  }
                },
                "required": [
                  "every"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "all": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  }
                },
                "required": [
                  "all"
                ],
                "additionalProperties": false
              }
            ]
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "room",
          "last"
        ],
        "additionalProperties": false,
        "title": "room"
      },
      {
        "type": "object",
        "properties": {
          "function": {
            "type": "string",
            "minLength": 1,
            "description": "The tool's name, such as `indicators.sma`."
          },
          "when": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9_]*$",
            "not": {
              "enum": [
                "self",
                "event"
              ]
            },
            "description": "The room connection it follows."
          },
          "input": {
            "type": "string",
            "minLength": 1,
            "description": "A CEL formula giving the tool's input."
          },
          "deadline": {
            "description": "How long to wait for the answer. 2 seconds when left out.",
            "type": "string",
            "pattern": "^[1-9][0-9]*[smhdw]$"
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "function",
          "when",
          "input"
        ],
        "additionalProperties": false,
        "title": "function"
      },
      {
        "type": "object",
        "properties": {
          "trade": {
            "type": "string",
            "minLength": 1,
            "description": "The trading thread."
          },
          "mode": {
            "type": "string",
            "const": "spot",
            "description": "The portfolio mode."
          },
          "assets": {
            "description": "The spot order's list, `[base, quote]`. Refused inside a group with `each`, whose copy gives its own.",
            "minItems": 2,
            "maxItems": 2,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "in_test": {
            "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
            "type": "string",
            "enum": [
              "pass",
              "block"
            ]
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "trade",
          "mode"
        ],
        "additionalProperties": false,
        "title": "trade, spot"
      },
      {
        "type": "object",
        "properties": {
          "channel": {
            "type": "string",
            "const": "scout",
            "description": "The scout's connection, under its fixed name: a block's question leaves by it, and the scout's tool calls arrive by it."
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "channel"
        ],
        "additionalProperties": false,
        "title": "scout"
      },
      {
        "type": "object",
        "properties": {
          "channel": {
            "type": "string",
            "const": "journal",
            "description": "The journal's connection, under its fixed name: a block's note leaves by it."
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "out": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "channel"
        ],
        "additionalProperties": false,
        "title": "journal"
      },
      {
        "type": "object",
        "properties": {
          "channel": {
            "type": "string",
            "const": "mission",
            "description": "The mission's connection, under its fixed name: a mission's start arrives by it."
          },
          "modifiers": {
            "type": "object",
            "properties": {
              "in": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "additionalProperties": false,
            "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
          }
        },
        "required": [
          "channel"
        ],
        "additionalProperties": false,
        "title": "mission"
      }
    ],
    "title": "A connection",
    "description": "A named source the blocks read: a value, a room, a tool's answer, or the thread its orders go to; or the scout, the journal or the mission, under their fixed names."
  },
  "error": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "error.schema.json",
    "type": "object",
    "properties": {
      "error": {
        "$ref": "#/$defs/error_body"
      }
    },
    "required": [
      "error"
    ],
    "additionalProperties": false,
    "title": "An error",
    "description": "The one shape for a thread that can't answer.",
    "$defs": {
      "error_body": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "rate_limited",
              "unauthorized",
              "venue_down",
              "refused",
              "invalid",
              "timeout"
            ],
            "description": "A closed list. A thread says the first four; the host adds `invalid` and `timeout`."
          },
          "message": {
            "type": "string",
            "description": "What went wrong, in words."
          },
          "retry_after_ms": {
            "description": "With `rate_limited`: how long the venue said to wait.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "kind",
          "message"
        ],
        "additionalProperties": false
      }
    }
  },
  "expectation.range": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "expectation.range.schema.json",
    "type": "object",
    "properties": {
      "normal": {
        "type": "number",
        "minimum": 0,
        "description": "The most the measure may be and still be met, in the measure's unit."
      },
      "limit": {
        "type": "number",
        "minimum": 0,
        "description": "The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`."
      },
      "on_miss": {
        "description": "What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.",
        "type": "string",
        "enum": [
          "note",
          "issue",
          "wake"
        ]
      },
      "runs": {
        "description": "When drifting too often counts as a miss: `{ \"of\": 20, \"drifted\": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.",
        "type": "object",
        "properties": {
          "of": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          },
          "drifted": {
            "type": "integer",
            "minimum": 1,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "of",
          "drifted"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "normal",
      "limit"
    ],
    "additionalProperties": false,
    "title": "A range"
  },
  "group": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "group.schema.json",
    "$ref": "#/$defs/group",
    "$defs": {
      "group": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "line",
                "description": "`line`: its children run in order; when one passes, the next listens."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "each": {
                "description": "A room connection: one copy of this group per list of assets on it.",
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                }
              },
              "copied_from": {
                "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
                "type": "object",
                "properties": {
                  "version": {
                    "type": "string",
                    "minLength": 1
                  },
                  "path": {
                    "type": "string"
                  }
                },
                "required": [
                  "version",
                  "path"
                ],
                "additionalProperties": false
              },
              "children": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "$ref": "#/$defs/node"
                },
                "description": "Blocks and groups, in order."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "children"
            ],
            "additionalProperties": false,
            "title": "line"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "if",
                "description": "`if`: its children are branches, read top to bottom; the first whose guard is true runs."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "each": {
                "description": "A room connection: one copy of this group per list of assets on it.",
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                }
              },
              "copied_from": {
                "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
                "type": "object",
                "properties": {
                  "version": {
                    "type": "string",
                    "minLength": 1
                  },
                  "path": {
                    "type": "string"
                  }
                },
                "required": [
                  "version",
                  "path"
                ],
                "additionalProperties": false
              },
              "children": {
                "minItems": 2,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "title": {
                      "type": "string",
                      "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                      "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                    },
                    "guard": {
                      "description": "A CEL guard. The last branch has none: it is the `else`.",
                      "type": "string",
                      "minLength": 1
                    },
                    "children": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "$ref": "#/$defs/node"
                      }
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "The node's stable id, unique in the file."
                    }
                  },
                  "required": [
                    "children"
                  ],
                  "additionalProperties": false
                },
                "description": "Branches, read top to bottom. The last has no guard: it is the `else`."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "children"
            ],
            "additionalProperties": false,
            "title": "if"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "all",
                "description": "`all`: its children listen at the same time."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "each": {
                "description": "A room connection: one copy of this group per list of assets on it.",
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                }
              },
              "copied_from": {
                "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
                "type": "object",
                "properties": {
                  "version": {
                    "type": "string",
                    "minLength": 1
                  },
                  "path": {
                    "type": "string"
                  }
                },
                "required": [
                  "version",
                  "path"
                ],
                "additionalProperties": false
              },
              "children": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "$ref": "#/$defs/node"
                },
                "description": "Blocks and groups, listening at the same time."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "children"
            ],
            "additionalProperties": false,
            "title": "all"
          }
        ],
        "title": "A group",
        "description": "A node of the tree: `line`, `if` or `all`."
      },
      "node": {
        "anyOf": [
          {
            "$ref": "#/$defs/block"
          },
          {
            "$ref": "#/$defs/group"
          }
        ]
      },
      "block": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "logic",
                "description": "`logic`: runs a CEL formula; `true` passes."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "pass": {
                "description": "`true` passes. Left out, it passes when its turn comes and its ask, if any, is answered.",
                "type": "string",
                "minLength": 1
              },
              "asks_scout": {
                "description": "`go`, or the value connection the scout fills.",
                "anyOf": [
                  {
                    "type": "string",
                    "const": "go"
                  },
                  {
                    "type": "string",
                    "pattern": "^[a-z][a-z0-9_]*$",
                    "not": {
                      "enum": [
                        "self",
                        "event"
                      ]
                    },
                    "description": "Lowercase letters, digits and `_`, starting with a letter, and never `self` or `event`."
                  }
                ]
              },
              "asks_user": {
                "description": "Asks you for a go or no-go, in place of the scout.",
                "type": "string",
                "const": "go"
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type"
            ],
            "additionalProperties": false,
            "title": "logic",
            "not": {
              "required": [
                "asks_scout",
                "asks_user"
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "listen",
                "description": "`listen`: reacts when new items arrive on `on`."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "on": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "The connection whose new items it reacts to."
              },
              "pass": {
                "type": "string",
                "minLength": 1,
                "description": "`true` passes."
              },
              "notify": {
                "description": "Tell the scout when it passes.",
                "type": "boolean",
                "const": true
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "on",
              "pass"
            ],
            "additionalProperties": false,
            "title": "listen"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "order",
                "description": "`order`: asks the door to place the mode's order."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "via": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "A `trade` connection. The order's mode and assets come from it."
              },
              "fields": {
                "description": "The spot order's fields, less `assets`, which come from `via`. Each is a value or `{ cel }`; `type` and `side` are values.",
                "$ref": "#/$defs/spot_fields"
              },
              "expect": {
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "enum": [
                    "slippage_bps",
                    "fill_seconds",
                    "unfilled_pct",
                    "stop_resting_seconds",
                    "bar_late_seconds"
                  ]
                },
                "additionalProperties": {
                  "type": "object",
                  "properties": {
                    "normal": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most the measure may be and still be met, in the measure's unit."
                    },
                    "limit": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`."
                    },
                    "on_miss": {
                      "description": "What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.",
                      "type": "string",
                      "enum": [
                        "note",
                        "issue",
                        "wake"
                      ]
                    },
                    "runs": {
                      "description": "When drifting too often counts as a miss: `{ \"of\": 20, \"drifted\": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.",
                      "type": "object",
                      "properties": {
                        "of": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        },
                        "drifted": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "of",
                        "drifted"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "normal",
                    "limit"
                  ],
                  "additionalProperties": false,
                  "title": "A range"
                },
                "description": "The ranges this order is measured against, by measure."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "via",
              "fields"
            ],
            "additionalProperties": false,
            "title": "order"
          }
        ],
        "title": "A block",
        "description": "A leaf of the tree: `logic`, `listen` or `order`."
      },
      "spot_fields": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty"
            ],
            "additionalProperties": false,
            "title": "market, by quantity",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "buy",
                "description": "`buy`. Only a buy spends a set amount."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "quote_qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the quote to spend. A market buy only."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "quote_qty"
            ],
            "additionalProperties": false,
            "title": "market, by what to spend"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "limit",
                "description": "Which order this is: `limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "post_only": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "price"
            ],
            "additionalProperties": false,
            "title": "limit",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss",
                "description": "Which order this is: `stop_loss`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "stop_loss"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss_limit",
                "description": "Which order this is: `stop_loss_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "stop_loss_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit",
                "description": "Which order this is: `take_profit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "take_profit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit_limit",
                "description": "Which order this is: `take_profit_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "take_profit_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "sell",
                "description": "`sell`. An oco guards what is held."
              },
              "type": {
                "type": "string",
                "const": "oco",
                "description": "Which order this is: `oco`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "stop_loss",
              "take_profit"
            ],
            "additionalProperties": false,
            "title": "oco"
          }
        ]
      }
    }
  },
  "journal.action-written-off": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.action-written-off.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "action.written_off"
      },
      "content": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string"
          },
          "note": {
            "type": "string"
          }
        },
        "required": [
          "action_id",
          "note"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "action.written_off"
  },
  "journal.adjustment-posted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.adjustment-posted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "adjustment.posted"
      },
      "content": {
        "type": "object",
        "properties": {
          "adjustment_id": {
            "type": "number"
          },
          "issue_id": {
            "type": "number"
          },
          "moved": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "approved_by": {
            "type": "string"
          }
        },
        "required": [
          "adjustment_id",
          "issue_id",
          "approved_by"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "adjustment.posted"
  },
  "journal.adjustment-proposed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.adjustment-proposed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "adjustment.proposed"
      },
      "content": {
        "type": "object",
        "properties": {
          "adjustment_id": {
            "type": "number"
          },
          "issue_id": {
            "type": "number"
          },
          "kind": {
            "type": "string"
          },
          "asset": {
            "type": "string"
          },
          "amount": {
            "type": "string"
          },
          "account": {
            "type": "string"
          },
          "explanation": {
            "type": "string"
          },
          "cites": {
            "type": "array",
            "items": {
              "type": "string"
            }
          }
        },
        "required": [
          "adjustment_id",
          "issue_id",
          "kind",
          "explanation",
          "cites"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "adjustment.proposed"
  },
  "journal.adjustment-refused": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.adjustment-refused.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "adjustment.refused"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "reason": {
            "type": "string"
          }
        },
        "required": [
          "issue_id",
          "reason"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "adjustment.refused"
  },
  "journal.adjustment-rejected": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.adjustment-rejected.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "adjustment.rejected"
      },
      "content": {
        "type": "object",
        "properties": {
          "adjustment_id": {
            "type": "number"
          },
          "issue_id": {
            "type": "number"
          },
          "note": {
            "type": "string"
          }
        },
        "required": [
          "adjustment_id",
          "issue_id"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "adjustment.rejected"
  },
  "journal.agent-read": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.agent-read.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "agent.read"
      },
      "content": {
        "type": "object",
        "properties": {
          "tool": {
            "type": "string"
          },
          "input": {},
          "answer": {
            "description": "Cut at 64 KB."
          }
        },
        "required": [
          "tool",
          "input",
          "answer"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "agent.read"
  },
  "journal.block-asked": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.block-asked.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "block.asked"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "title": {
            "type": "string"
          },
          "directions": {
            "type": "string"
          },
          "values": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "deadline": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "to": {
            "type": "string",
            "enum": [
              "scout",
              "user"
            ]
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The block's stable id."
          }
        },
        "required": [
          "block",
          "values",
          "deadline",
          "to"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "block.asked"
  },
  "journal.block-cant-say": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.block-cant-say.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "block.cant_say"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "formula": {
            "type": "string",
            "description": "The formula that gave no answer, as written."
          },
          "why": {
            "type": "string",
            "enum": [
              "missing",
              "deadline",
              "gap",
              "error"
            ],
            "description": "Why it gave no answer: a missing connection (`missing`), a deadline (`deadline`), a gap (`gap`), or an error (`error`)."
          },
          "code": {
            "type": "string",
            "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$",
            "description": "A stable code for the cause, beside `why`."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The block's stable id."
          }
        },
        "required": [
          "block",
          "formula",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "block.cant_say"
  },
  "journal.block-failed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.block-failed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "block.failed"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "error": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string"
              },
              "code": {
                "type": "string",
                "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "kind",
              "message"
            ],
            "additionalProperties": false
          },
          "to": {
            "type": "string",
            "enum": [
              "scout",
              "user"
            ],
            "description": "Who it went to: the scout, or `user` when the scout is down."
          },
          "title": {
            "type": "string"
          },
          "directions": {
            "type": "string"
          },
          "values": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "What it read, marked as evidence."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The block's stable id."
          }
        },
        "required": [
          "block",
          "error",
          "to",
          "values"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "block.failed"
  },
  "journal.block-notified": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.block-notified.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "block.notified"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "title": {
            "type": "string"
          },
          "directions": {
            "type": "string"
          },
          "values": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "What it read, marked as evidence."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The block's stable id."
          }
        },
        "required": [
          "block",
          "values"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "block.notified"
  },
  "journal.block-unknown": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.block-unknown.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "block.unknown"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "type": {
            "type": "string"
          }
        },
        "required": [
          "block",
          "type"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "block.unknown"
  },
  "journal.blocked": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.blocked.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "blocked"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "assets": {
            "$ref": "#/$defs/asset_list"
          },
          "reason": {
            "type": "string"
          }
        },
        "required": [
          "orb_id",
          "reason"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "blocked",
    "$defs": {
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "journal.chat": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.chat.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "chat"
      },
      "content": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string"
          }
        },
        "required": [
          "text"
        ],
        "additionalProperties": false,
        "description": "Its mission is the entry's own column (journal rule 2), never its content."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "chat"
  },
  "journal.checkin-due": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.checkin-due.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "checkin.due"
      },
      "content": {
        "type": "object",
        "properties": {
          "every_ms": {
            "type": "integer",
            "minimum": 60000,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "every_ms"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "checkin.due"
  },
  "journal.connection-missed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.connection-missed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "connection.missed"
      },
      "content": {
        "type": "object",
        "properties": {
          "connection": {
            "type": "string"
          },
          "coins": {
            "type": "array",
            "items": {
              "$ref": "#/$defs/asset_list"
            }
          }
        },
        "required": [
          "connection",
          "coins"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "connection.missed",
    "$defs": {
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "journal.deployment-fitted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.deployment-fitted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "deployment.fitted"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 7.2a."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "deployment.fitted"
  },
  "journal.deployment-fitting": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.deployment-fitting.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "deployment.fitting"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 7.2a."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "deployment.fitting"
  },
  "journal.deployment-refused": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.deployment-refused.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "deployment.refused"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 7.2a."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "deployment.refused"
  },
  "journal.drill": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.drill.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "drill"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "drill": {}
        },
        "required": [
          "orb_id",
          "drill"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "drill"
  },
  "journal.entry-levels": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.entry-levels.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "entry.levels"
      },
      "content": {
        "type": "object",
        "properties": {
          "mission_id": {
            "type": "number"
          },
          "stop": {
            "type": "string"
          },
          "target": {
            "type": "string"
          }
        },
        "required": [
          "mission_id"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "entry.levels"
  },
  "journal.expectation-drifted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.expectation-drifted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "expectation.drifted"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "measure": {
            "type": "string",
            "enum": [
              "slippage_bps",
              "fill_seconds",
              "unfilled_pct",
              "stop_resting_seconds",
              "bar_late_seconds"
            ]
          },
          "value": {
            "type": "number"
          },
          "normal": {
            "type": "number"
          },
          "limit": {
            "type": "number"
          }
        },
        "required": [
          "block",
          "measure",
          "value",
          "normal",
          "limit"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "expectation.drifted"
  },
  "journal.expectation-missed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.expectation-missed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "expectation.missed"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "measure": {
            "type": "string",
            "enum": [
              "slippage_bps",
              "fill_seconds",
              "unfilled_pct",
              "stop_resting_seconds",
              "bar_late_seconds"
            ]
          },
          "value": {
            "description": "Null when a measure in seconds had no value by its limit (expectations rule 6).",
            "type": [
              "number",
              "null"
            ]
          },
          "normal": {
            "type": "number"
          },
          "limit": {
            "type": "number"
          },
          "by": {
            "type": "string",
            "enum": [
              "limit",
              "runs"
            ]
          },
          "drifts": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "on_miss": {
            "type": "string",
            "enum": [
              "note",
              "issue",
              "wake"
            ]
          }
        },
        "required": [
          "block",
          "measure",
          "value",
          "normal",
          "limit",
          "by",
          "on_miss"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "expectation.missed"
  },
  "journal.expectation-report": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.expectation-report.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "expectation.report"
      },
      "content": {
        "type": "object",
        "properties": {
          "deployment_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "day": {
            "type": "string",
            "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
          },
          "measures": {
            "type": "object",
            "propertyNames": {
              "type": "string",
              "enum": [
                "slippage_bps",
                "fill_seconds",
                "unfilled_pct",
                "stop_resting_seconds",
                "bar_late_seconds"
              ]
            },
            "additionalProperties": {
              "type": "object",
              "properties": {
                "met": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                "drifted": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                "missed": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                "middle": {
                  "type": [
                    "number",
                    "null"
                  ]
                },
                "worst": {
                  "type": [
                    "number",
                    "null"
                  ]
                }
              },
              "required": [
                "met",
                "drifted",
                "missed",
                "middle",
                "worst"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "deployment_id",
          "day",
          "measures"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "expectation.report"
  },
  "journal.fill": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.fill.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "fill"
      },
      "content": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string"
          },
          "mission_id": {
            "type": "number"
          },
          "assets": {
            "$ref": "#/$defs/asset_list"
          },
          "trade": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "A trade, as its mode's own JSON."
          },
          "qty": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount",
            "description": "What filled, in the units the books keep the position in."
          },
          "price": {
            "type": "string"
          },
          "fee": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "pnl": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "moved": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "simulated": {
            "type": "boolean"
          },
          "basis": {
            "description": "What a simulated fill was priced from.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "gap": {
            "description": "A resting order decided across a gap in the bars.",
            "type": "boolean"
          }
        },
        "required": [
          "action_id",
          "mission_id",
          "assets",
          "trade",
          "qty",
          "price",
          "simulated"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "fill",
    "$defs": {
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "journal.fill-not-applied": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.fill-not-applied.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "fill.not_applied"
      },
      "content": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string"
          },
          "reason": {
            "type": "string"
          },
          "said": {}
        },
        "required": [
          "action_id",
          "reason",
          "said"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "fill.not_applied"
  },
  "journal.head": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.head.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "description": "The entry's type: one of the tables below, or a thread's own."
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "The type's own fields. Money is always `{ amount, asset, decimals }`."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "Every entry"
  },
  "journal.issue-chat": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.issue-chat.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "issue.chat"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "text": {
            "type": "string"
          }
        },
        "required": [
          "issue_id",
          "text"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "issue.chat"
  },
  "journal.issue-failed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.issue-failed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "issue.failed"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "reason": {
            "type": "string"
          },
          "through_seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "issue_id",
          "reason",
          "through_seq"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "issue.failed"
  },
  "journal.issue-opened": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.issue-opened.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "issue.opened"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "kind": {
            "type": "string"
          },
          "summary": {
            "type": "string"
          }
        },
        "required": [
          "issue_id",
          "kind",
          "summary"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "issue.opened"
  },
  "journal.issue-resolved": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.issue-resolved.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "issue.resolved"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "why": {
            "type": "string"
          }
        },
        "required": [
          "issue_id",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "issue.resolved"
  },
  "journal.issue-said": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.issue-said.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "issue.said"
      },
      "content": {
        "type": "object",
        "properties": {
          "issue_id": {
            "type": "number"
          },
          "text": {
            "type": "string"
          },
          "through_seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "issue_id",
          "text",
          "through_seq"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "issue.said"
  },
  "journal.kill": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.kill.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "kill"
      },
      "content": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "reason": {
            "type": "string"
          },
          "scope": {
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "const": "tradespace"
                  }
                },
                "required": [
                  "kind"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "sector",
                      "orb",
                      "strategy",
                      "mission"
                    ]
                  },
                  "id": {
                    "type": "integer",
                    "minimum": -9007199254740991,
                    "maximum": 9007199254740991
                  }
                },
                "required": [
                  "kind",
                  "id"
                ],
                "additionalProperties": false
              },
              {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "const": "release"
                  },
                  "hash": {
                    "type": "string",
                    "minLength": 1
                  }
                },
                "required": [
                  "kind",
                  "hash"
                ],
                "additionalProperties": false
              }
            ]
          },
          "level": {
            "type": "string",
            "enum": [
              "reduce",
              "flatten",
              "freeze"
            ]
          },
          "why": {
            "type": "string"
          }
        },
        "required": [
          "id",
          "reason",
          "scope",
          "level",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "kill"
  },
  "journal.kill-lifted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.kill-lifted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "kill.lifted"
      },
      "content": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "why": {
            "type": "string"
          }
        },
        "required": [
          "id",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "kill.lifted"
  },
  "journal.mission-closed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.mission-closed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "mission.closed"
      },
      "content": {
        "type": "object",
        "properties": {
          "realized": {
            "anyOf": [
              {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              },
              {
                "type": "null"
              }
            ],
            "description": "One amount per quote asset, or null when the venue hasn't said."
          },
          "by": {
            "type": "string",
            "enum": [
              "block",
              "scout",
              "user",
              "kill",
              "venue_order"
            ]
          }
        },
        "required": [
          "realized",
          "by"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "mission.closed"
  },
  "journal.mission-closing": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.mission-closing.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "mission.closing"
      },
      "content": {
        "type": "object",
        "properties": {
          "by": {
            "type": "string",
            "enum": [
              "block",
              "scout",
              "user",
              "kill"
            ]
          },
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "kill": {
            "type": "string"
          }
        },
        "required": [
          "by"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "mission.closing"
  },
  "journal.mission-live": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.mission-live.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "mission.live"
      },
      "content": {
        "type": "object",
        "properties": {
          "fill": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "The seq of the first `fill` entry."
          }
        },
        "required": [
          "fill"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "mission.live"
  },
  "journal.mission-started": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.mission-started.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "mission.started"
      },
      "content": {
        "type": "object",
        "properties": {
          "deployment_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "version": {
            "type": "string",
            "description": "The strategy's version."
          },
          "lane": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {
              "type": "integer",
              "minimum": -9007199254740991,
              "maximum": 9007199254740991
            },
            "description": "Each trade connection's orb."
          }
        },
        "required": [
          "deployment_id",
          "version",
          "lane"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "mission.started"
  },
  "journal.order-modified": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.order-modified.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "order.modified"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.2`."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The block's stable id."
          },
          "connection": {
            "type": "string",
            "minLength": 1,
            "description": "The trade connection whose `out` modifiers changed the order."
          },
          "ask": {
            "type": "string",
            "minLength": 1,
            "description": "The ask id sent to the door."
          },
          "asked": {
            "description": "The order the block asked for, before modifiers."
          },
          "sent": {
            "description": "The order sent, after modifiers."
          }
        },
        "required": [
          "block",
          "connection",
          "ask",
          "asked",
          "sent"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "order.modified"
  },
  "journal.policy-changed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.policy-changed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "policy.changed"
      },
      "content": {
        "type": "object",
        "properties": {
          "scope": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "sector",
                  "orb"
                ]
              },
              "id": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "kind",
              "id"
            ],
            "additionalProperties": false
          },
          "policy": {}
        },
        "required": [
          "scope",
          "policy"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "policy.changed"
  },
  "journal.position-dust": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.position-dust.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "position.dust"
      },
      "content": {
        "type": "object",
        "properties": {
          "mission_id": {
            "type": "number"
          },
          "moved": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "why": {
            "type": "string"
          }
        },
        "required": [
          "mission_id",
          "moved",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "position.dust"
  },
  "journal.reconcile-accepted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-accepted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.accepted"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "moved": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          }
        },
        "required": [
          "orb_id",
          "moved"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.accepted"
  },
  "journal.reconcile-baseline": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-baseline.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.baseline"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "balances": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "lines": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "as_of": {
            "type": "number"
          }
        },
        "required": [
          "orb_id",
          "balances",
          "as_of"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.baseline"
  },
  "journal.reconcile-day-closed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-day-closed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.day_closed"
      },
      "content": {
        "type": "object",
        "properties": {
          "date": {
            "type": "string"
          },
          "agrees": {
            "type": "boolean"
          },
          "adjustments": {
            "type": "number"
          },
          "open": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "issue_id": {
                  "type": "number"
                },
                "summary": {
                  "type": "string"
                },
                "open_days": {
                  "type": "number"
                }
              },
              "required": [
                "issue_id",
                "summary",
                "open_days"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "date",
          "agrees",
          "adjustments",
          "open"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.day_closed"
  },
  "journal.reconcile-disputed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-disputed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.disputed"
      },
      "content": {
        "type": "object",
        "properties": {
          "mission_id": {
            "type": "number"
          },
          "ours": {
            "type": "string"
          },
          "venue": {
            "type": "string"
          },
          "as_of": {
            "type": "number"
          }
        },
        "required": [
          "mission_id",
          "ours",
          "venue",
          "as_of"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.disputed"
  },
  "journal.reconcile-dust": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-dust.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.dust"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "moved": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "usd": {
            "type": "string"
          }
        },
        "required": [
          "orb_id",
          "moved",
          "usd"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.dust"
  },
  "journal.reconcile-position": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-position.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.position"
      },
      "content": {
        "type": "object",
        "properties": {
          "mission_id": {
            "type": "number"
          },
          "moved": {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "why": {
            "type": "string"
          }
        },
        "required": [
          "mission_id",
          "moved",
          "why"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.position"
  },
  "journal.reconcile-posted": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-posted.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.posted"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "line": {}
        },
        "required": [
          "orb_id",
          "line"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.posted"
  },
  "journal.reconcile-unexplained": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.reconcile-unexplained.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "reconcile.unexplained"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "asset": {
            "type": "string"
          },
          "expected": {
            "type": "string"
          },
          "reported": {
            "type": "string"
          },
          "as_of": {
            "type": "number"
          }
        },
        "required": [
          "orb_id",
          "asset",
          "expected",
          "reported",
          "as_of"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "reconcile.unexplained"
  },
  "journal.refused": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.refused.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "refused"
      },
      "content": {
        "type": "object",
        "properties": {
          "mission_id": {
            "type": [
              "number",
              "null"
            ]
          },
          "side": {
            "type": "string",
            "enum": [
              "buy",
              "sell"
            ]
          },
          "effect": {
            "type": "string",
            "enum": [
              "open",
              "close",
              "stop",
              "cancel"
            ]
          },
          "step": {
            "type": "string"
          },
          "reason": {
            "type": "string"
          }
        },
        "anyOf": [
          {
            "required": [
              "side"
            ]
          },
          {
            "required": [
              "effect"
            ]
          }
        ],
        "required": [
          "mission_id",
          "step",
          "reason"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "refused"
  },
  "journal.review-done": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.review-done.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "review.done"
      },
      "content": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string"
          },
          "through_seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "text",
          "through_seq"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "review.done"
  },
  "journal.scout-answered": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.scout-answered.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "scout.answered"
      },
      "content": {
        "type": "object",
        "properties": {
          "tool": {
            "type": "string"
          },
          "input": {},
          "changed": {
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "description": "The block's number, such as `1.3a`."
            }
          },
          "refused": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "block": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The block's number, such as `1.3a`."
                },
                "reason": {
                  "type": "string"
                }
              },
              "required": [
                "block",
                "reason"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "tool",
          "input",
          "changed",
          "refused"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "scout.answered"
  },
  "journal.scout-failed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.scout-failed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "scout.failed"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 6.7b."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "scout.failed"
  },
  "journal.scout-said": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.scout-said.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "scout.said"
      },
      "content": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "analysis",
              "confidence",
              "reflection",
              "reply"
            ]
          },
          "text": {
            "type": "string"
          },
          "confidence": {
            "type": "number",
            "minimum": 0,
            "maximum": 1
          }
        },
        "required": [
          "kind",
          "text"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "scout.said"
  },
  "journal.secret-stored": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.secret-stored.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "secret.stored"
      },
      "content": {
        "type": "object",
        "properties": {
          "orb_id": {
            "type": "number"
          },
          "thread": {
            "type": "string"
          },
          "name": {
            "type": "string"
          }
        },
        "required": [
          "orb_id",
          "thread",
          "name"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "secret.stored"
  },
  "journal.template-approved": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.template-approved.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "template.approved"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 7.2b."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "template.approved"
  },
  "journal.template-proposed": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.template-proposed.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "template.proposed"
      },
      "content": {
        "type": "object",
        "properties": {
          "base_version": {
            "type": "string"
          },
          "patch": {
            "type": "array",
            "items": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {}
            },
            "description": "A JSON Patch."
          },
          "hash": {
            "type": "string"
          },
          "check": {
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "passed": {
                    "type": "boolean",
                    "const": true,
                    "description": "The file passed every check."
                  },
                  "names": {
                    "type": "object",
                    "propertyNames": {
                      "type": "string"
                    },
                    "additionalProperties": {
                      "type": "object",
                      "propertyNames": {
                        "type": "string"
                      },
                      "additionalProperties": {}
                    },
                    "description": "Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name))."
                  }
                },
                "required": [
                  "passed",
                  "names"
                ],
                "additionalProperties": false,
                "title": "passed"
              },
              {
                "type": "object",
                "properties": {
                  "passed": {
                    "type": "boolean",
                    "const": false,
                    "description": "Refused."
                  },
                  "refusals": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "block": {
                          "anyOf": [
                            {
                              "type": "string",
                              "pattern": "^[0-9]+[a-z]?([.\\u00B7][0-9]+[a-z]?)*$"
                            },
                            {
                              "type": "null"
                            }
                          ],
                          "description": "The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top."
                        },
                        "pointer": {
                          "type": "string",
                          "description": "A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`."
                        },
                        "reason": {
                          "type": "string",
                          "minLength": 1,
                          "description": "Why, in plain words."
                        }
                      },
                      "required": [
                        "block",
                        "pointer",
                        "reason"
                      ],
                      "additionalProperties": false
                    },
                    "description": "Every refusal, each with its block's number and the reason."
                  }
                },
                "required": [
                  "passed",
                  "refusals"
                ],
                "additionalProperties": false,
                "title": "refused"
              }
            ],
            "title": "What check gives back",
            "description": "Passed, or every refusal with its block's number and the reason."
          },
          "evidence": {
            "description": "The seqs of the entries it rests on.",
            "type": "array",
            "items": {
              "type": "integer",
              "minimum": -9007199254740991,
              "maximum": 9007199254740991
            }
          }
        },
        "required": [
          "base_version",
          "patch",
          "hash",
          "check"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "template.proposed"
  },
  "journal.template-rejected": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.template-rejected.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "template.rejected"
      },
      "content": {
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {},
        "description": "Build plan 7.2b."
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "template.rejected"
  },
  "journal.tool-answered": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.tool-answered.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "tool.answered"
      },
      "content": {
        "type": "object",
        "properties": {
          "connection": {
            "type": "string"
          },
          "tool": {
            "type": "string"
          },
          "input": {},
          "answer": {
            "description": "Cut at 64 KB."
          }
        },
        "required": [
          "connection",
          "tool",
          "input",
          "answer"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "tool.answered"
  },
  "journal.user-answered": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.user-answered.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "user.answered"
      },
      "content": {
        "type": "object",
        "properties": {
          "block": {
            "type": "string",
            "minLength": 1,
            "description": "The block's number, such as `1.3a`."
          },
          "answer": {
            "type": "string",
            "enum": [
              "yes",
              "no"
            ]
          }
        },
        "required": [
          "block",
          "answer"
        ],
        "additionalProperties": false
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "user.answered"
  },
  "journal.user-feedback": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "journal.user-feedback.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "sector_id": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991
      },
      "mission_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The mission it belongs to, or null."
      },
      "deployment_id": {
        "anyOf": [
          {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          {
            "type": "null"
          }
        ],
        "description": "The deployment it is about while fitting, or null."
      },
      "seq": {
        "type": "integer",
        "minimum": -9007199254740991,
        "maximum": 9007199254740991,
        "description": "Its order in its sector."
      },
      "at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "visible_at": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Epoch ms."
      },
      "by": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "thread",
              "composer",
              "scout",
              "compliance",
              "door",
              "policy",
              "user",
              "host"
            ]
          },
          "id": {
            "type": "string"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false,
        "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
      },
      "cause": {
        "description": "The id of what led to it, or null.",
        "type": [
          "string",
          "null"
        ]
      },
      "type": {
        "type": "string",
        "const": "user.feedback"
      },
      "content": {
        "type": "object",
        "properties": {
          "about": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "rating": {
            "anyOf": [
              {
                "type": "string",
                "enum": [
                  "up",
                  "down"
                ]
              },
              {
                "type": "null"
              }
            ]
          },
          "comment": {
            "anyOf": [
              {
                "type": "string",
                "maxLength": 2000
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "about",
          "rating",
          "comment"
        ],
        "additionalProperties": false,
        "not": {
          "properties": {
            "rating": {
              "type": "null"
            },
            "comment": {
              "type": "null"
            }
          },
          "required": [
            "rating",
            "comment"
          ]
        }
      }
    },
    "required": [
      "id",
      "sector_id",
      "mission_id",
      "deployment_id",
      "seq",
      "at",
      "visible_at",
      "by",
      "cause",
      "type",
      "content"
    ],
    "additionalProperties": false,
    "title": "user.feedback"
  },
  "kill.entry": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "kill.entry.schema.json",
    "type": "object",
    "properties": {
      "id": {
        "type": "string"
      },
      "reason": {
        "type": "string"
      },
      "scope": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "const": "tradespace"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "sector",
                  "orb",
                  "strategy",
                  "mission"
                ]
              },
              "id": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "kind",
              "id"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "const": "release"
              },
              "hash": {
                "type": "string",
                "minLength": 1
              }
            },
            "required": [
              "kind",
              "hash"
            ],
            "additionalProperties": false
          }
        ]
      },
      "level": {
        "type": "string",
        "enum": [
          "reduce",
          "flatten",
          "freeze"
        ]
      },
      "why": {
        "type": "string"
      }
    },
    "required": [
      "id",
      "reason",
      "scope",
      "level",
      "why"
    ],
    "additionalProperties": false
  },
  "kill.scope": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "kill.scope.schema.json",
    "anyOf": [
      {
        "title": "tradespace",
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "tradespace"
          }
        },
        "required": [
          "kind"
        ],
        "additionalProperties": false
      },
      {
        "title": "sector, orb, strategy, or mission",
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "sector",
              "orb",
              "strategy",
              "mission"
            ]
          },
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "kind",
          "id"
        ],
        "additionalProperties": false
      },
      {
        "title": "release",
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "const": "release"
          },
          "hash": {
            "type": "string",
            "minLength": 1
          }
        },
        "required": [
          "kind",
          "hash"
        ],
        "additionalProperties": false
      }
    ]
  },
  "manifest": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "manifest.schema.json",
    "type": "object",
    "properties": {
      "name": {
        "type": "string",
        "pattern": "^[a-z0-9][a-z0-9-]*$",
        "description": "The thread's name."
      },
      "version": {
        "type": "string",
        "pattern": "^\\d+\\.\\d+\\.\\d+",
        "description": "Its version."
      },
      "author": {
        "type": "string",
        "description": "Its author."
      },
      "group": {
        "description": "The name of the group it installs with. Threads that share it are installed together.",
        "type": "string"
      },
      "network": {
        "description": "Makes this a network thread, which makes orbs. `custody: \"thread\"` means it holds the venue's credentials itself; `\"wallet\"` means it signs with [the wallet](/reference/threads/bindings/wallet).",
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "minLength": 1
          },
          "custody": {
            "type": "string",
            "enum": [
              "thread",
              "wallet"
            ]
          }
        },
        "required": [
          "id",
          "custody"
        ],
        "additionalProperties": false
      },
      "requires": {
        "description": "Makes this an extension, which goes only on orbs that network made. With neither `network` nor `requires`, it is a data thread.",
        "type": "object",
        "properties": {
          "network": {
            "type": "string",
            "pattern": "^[a-z0-9-]+@.+$"
          }
        },
        "required": [
          "network"
        ],
        "additionalProperties": false
      },
      "capabilities": {
        "description": "The one declaration. It drives the install screen, the door's checks, the agents' tools and the app's buttons. See [capabilities](/reference/threads/capabilities/overview). Left out, it declares nothing.",
        "type": "object",
        "properties": {
          "simulated": {
            "description": "`true` means everything this thread says about money is made up. Left out: `false`.",
            "type": "boolean"
          },
          "market_data": {
            "description": "Market data: bars, quotes, depth, marks and funding.",
            "type": "object",
            "properties": {
              "intervals": {
                "description": "Bar intervals: a whole number and `s`, `m`, `h`, `d` or `w`, such as `15m`. No months. Left out: no bars.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[1-9]\\d*[smhdw]$"
                }
              },
              "history_days": {
                "description": "How many days of past it serves: a whole number, 0 or more. Required with `intervals`.",
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              },
              "quotes": {
                "description": "It serves quotes. Left out: `false`.",
                "type": "boolean"
              },
              "sized_quotes": {
                "description": "Its quotes depend on the size asked, as a pool's do. Needs `quotes`. Left out: `false`.",
                "type": "boolean"
              },
              "depth": {
                "description": "It serves the order book. Left out: `false`.",
                "type": "boolean"
              },
              "marks": {
                "description": "It serves mark prices. Needs `perp`, `future` or `option`. Left out: `false`.",
                "type": "boolean"
              },
              "funding": {
                "description": "It serves funding rates. Needs `perp`. Left out: `false`.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          },
          "data": {
            "description": "Data rooms of its own, by topic.",
            "type": "object",
            "properties": {
              "topics": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "name": {
                      "type": "string",
                      "pattern": "^[a-z0-9-]+$",
                      "description": "Lowercase letters, digits and `-`."
                    },
                    "history_days": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 9007199254740991,
                      "description": "How many days of past it serves. `0` means it only exists live."
                    },
                    "body": {
                      "type": "object",
                      "propertyNames": {
                        "type": "string"
                      },
                      "additionalProperties": {},
                      "description": "The JSON Schema of each item's body. Required: an untyped topic isn't installed, and every item is checked against it when it is published. Once released, it never changes: a new shape is a new topic."
                    }
                  },
                  "required": [
                    "name",
                    "history_days",
                    "body"
                  ],
                  "additionalProperties": false
                },
                "description": "At least one topic."
              }
            },
            "required": [
              "topics"
            ],
            "additionalProperties": false
          },
          "instruments": {
            "description": "What it lists as tradable.",
            "type": "object",
            "properties": {
              "kinds": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "spot",
                    "perp",
                    "future",
                    "option",
                    "pool",
                    "outcome"
                  ]
                },
                "description": "At least one of `spot`, `perp`, `future`, `option`, `pool`, `outcome`."
              }
            },
            "required": [
              "kinds"
            ],
            "additionalProperties": false
          },
          "trade": {
            "description": "One key per mode, at least one built mode (`spot` today). Anything else under a mode is what [that mode's spec](/modes/overview) says, and is checked by that mode.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {
              "type": "object",
              "properties": {
                "order_types": {
                  "minItems": 1,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1
                  },
                  "description": "`market`, and any other type the mode's order lists. For `spot`: [the seven types](/reference/modes/spot/overview#what-each-type-needs)."
                },
                "brackets": {
                  "description": "Its venue places attachments itself. Left out: `false`.",
                  "type": "boolean"
                }
              },
              "required": [
                "order_types"
              ],
              "additionalProperties": {}
            }
          },
          "statement": {
            "description": "It says what the account holds.",
            "type": "object",
            "properties": {
              "lines": {
                "description": "The statement lists each movement, such as a deposit, a trade or a fee. Left out: `false`.",
                "type": "boolean"
              },
              "positions": {
                "description": "It lists the positions the account holds. Left out: `false`.",
                "type": "boolean"
              },
              "fees": {
                "description": "It gives the account's fee rates. Left out: `false`.",
                "type": "boolean"
              }
            },
            "additionalProperties": false
          },
          "transfer": {
            "description": "It moves money out, only through the door.",
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z0-9_-]+:[^*\\s]+$"
                },
                "description": "At least one asset by its full name. No wildcard."
              }
            },
            "required": [
              "assets"
            ],
            "additionalProperties": false
          },
          "sign": {
            "description": "It signs with the wallet.",
            "type": "object",
            "properties": {
              "chains": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z0-9-]+:[a-zA-Z0-9-]+$"
                },
                "description": "At least one chain, named the [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) way, such as `eip155:1` for Ethereum."
              },
              "standards": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "eip1559",
                    "eip712",
                    "eip191",
                    "solana"
                  ]
                },
                "description": "At least one of `eip1559`, `eip712`, `eip191`, `solana`."
              }
            },
            "required": [
              "chains",
              "standards"
            ],
            "additionalProperties": false
          },
          "credentials": {
            "description": "The secrets it needs from the user.",
            "type": "object",
            "properties": {
              "kinds": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "type": "string",
                  "enum": [
                    "api_key",
                    "cookie",
                    "oauth_token"
                  ]
                },
                "description": "At least one of `api_key`, `cookie`, `oauth_token`."
              }
            },
            "required": [
              "kinds"
            ],
            "additionalProperties": false
          }
        },
        "additionalProperties": false
      },
      "account": {
        "description": "One plain sentence, shown at install, saying what it does with the user's account. It should agree with `capabilities`, but no check enforces that: the install screen shows the sentence beside the capabilities, and the user judges.",
        "type": "string",
        "minLength": 1
      },
      "hosts": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "description": "The origins it says it talks to, shown at install. See [hosts](/reference/threads/hosts). A thread with none reaches nothing."
      },
      "permissions": {
        "type": "array",
        "items": {
          "type": "string",
          "enum": [
            "storage::isolated",
            "storage::network",
            "store",
            "secrets",
            "journal:fills",
            "wallet"
          ]
        },
        "description": "Which modules it gets, each one a binding. See [bindings](/reference/threads/bindings/overview)."
      },
      "rooms": {
        "description": "[Rooms](/reference/threads/rooms/overview) of its own: each one's `body` schema, the shape of one item in its list, and the `history` tool that serves its past. The rooms a capability implies need no entry.",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {
          "type": "object",
          "properties": {
            "body": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {},
              "description": "The schema of each item in the room's list. Required."
            },
            "history": {
              "description": "The tool that serves its past.",
              "type": "string",
              "minLength": 1
            }
          },
          "required": [
            "body"
          ],
          "additionalProperties": false
        }
      },
      "tools": {
        "description": "[Tools](/reference/threads/tools/overview) of its own: each one's `input` and `output` schema, and whether it is `pure`. They only read: a tool of its own can't move money.",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {
          "type": "object",
          "properties": {
            "input": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {},
              "description": "A JSON Schema."
            },
            "output": {
              "type": "object",
              "propertyNames": {
                "type": "string"
              },
              "additionalProperties": {},
              "description": "A JSON Schema."
            },
            "pure": {
              "description": "The same input always gives the same answer.",
              "type": "boolean"
            }
          },
          "required": [
            "input",
            "output"
          ],
          "additionalProperties": false
        }
      },
      "listens": {
        "description": "The rooms it listens to, from the host and other threads, shown at install like any permission. `{orb}` is filled in when its sandbox starts.",
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "room": {
              "type": "string",
              "minLength": 1
            },
            "last": {
              "type": "integer",
              "minimum": 1,
              "maximum": 9007199254740991
            }
          },
          "required": [
            "room",
            "last"
          ],
          "additionalProperties": false
        }
      },
      "calls": {
        "description": "The tools of other threads it calls, shown at install like any permission.",
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "contributes": {
        "description": "Panels, and journal entry types of its own. A thread never adds blocks to the composer: a strategy connects to a thread through [a connection](/reference/composer/connections).",
        "type": "object",
        "properties": {
          "panels": {},
          "blocks": {},
          "journal_types": {}
        },
        "additionalProperties": false
      },
      "ui": {
        "description": "Panels, by slot. Each names the `rooms` it listens to and the `tools` it calls. See [panels](/reference/threads/panels). Planned.",
        "type": "object",
        "propertyNames": {
          "type": "string"
        },
        "additionalProperties": {}
      }
    },
    "required": [
      "name",
      "version",
      "author",
      "hosts",
      "permissions"
    ],
    "additionalProperties": false,
    "title": "A manifest",
    "description": "A thread's agx.json."
  },
  "message": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "message.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "room": {
            "type": "string",
            "minLength": 1,
            "description": "The room's name."
          },
          "source": {
            "type": "string",
            "minLength": 1,
            "description": "The release that published it."
          },
          "sent": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "When it was published."
          },
          "time": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "When the newest item, index 0, was true at its source, in epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "When the thread could first know it. Left out when it is the same as `time`. A replay hands messages over in this order."
          },
          "body": {
            "type": "array",
            "description": "The room's list, newest first: index 0 is the latest. Each item fits the room's schema. A new message replaces the last whole."
          }
        },
        "required": [
          "room",
          "source",
          "sent",
          "time",
          "body"
        ],
        "additionalProperties": false,
        "title": "a list"
      },
      {
        "type": "object",
        "properties": {
          "room": {
            "type": "string",
            "minLength": 1,
            "description": "The room's name."
          },
          "source": {
            "type": "string",
            "minLength": 1,
            "description": "The release that published it."
          },
          "sent": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "When it was published."
          },
          "error": {
            "$ref": "#/$defs/error_body"
          }
        },
        "required": [
          "room",
          "source",
          "sent",
          "error"
        ],
        "additionalProperties": false,
        "title": "an error"
      }
    ],
    "title": "A message",
    "description": "One body in a fixed envelope. Each new message replaces the last.",
    "$defs": {
      "error_body": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": [
              "rate_limited",
              "unauthorized",
              "venue_down",
              "refused",
              "invalid",
              "timeout"
            ],
            "description": "A closed list. A thread says the first four; the host adds `invalid` and `timeout`."
          },
          "message": {
            "type": "string",
            "description": "What went wrong, in words."
          },
          "retry_after_ms": {
            "description": "With `rate_limited`: how long the venue said to wait.",
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "kind",
          "message"
        ],
        "additionalProperties": false
      }
    }
  },
  "money": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "money.schema.json",
    "type": "object",
    "properties": {
      "amount": {
        "type": "string",
        "pattern": "^-?\\d+$",
        "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
      },
      "asset": {
        "type": "string",
        "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
        "description": "The asset, named `type:address`, such as `binance:SOL`."
      },
      "decimals": {
        "type": "integer",
        "minimum": 0,
        "maximum": 36,
        "description": "How many decimal places the asset has."
      }
    },
    "required": [
      "amount",
      "asset",
      "decimals"
    ],
    "additionalProperties": false,
    "title": "An amount"
  },
  "money.view": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "money.view.schema.json",
    "type": "object",
    "properties": {
      "usd": {
        "type": "object",
        "properties": {
          "amount": {
            "type": "string",
            "pattern": "^-?\\d+$",
            "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
          },
          "asset": {
            "type": "string",
            "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
            "description": "The asset, named `type:address`, such as `binance:SOL`."
          },
          "decimals": {
            "type": "integer",
            "minimum": 0,
            "maximum": 36,
            "description": "How many decimal places the asset has."
          }
        },
        "required": [
          "amount",
          "asset",
          "decimals"
        ],
        "additionalProperties": false,
        "title": "An amount",
        "description": "The sum of what was priced only. Nothing unpriced is counted."
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The oldest price it used."
      },
      "source": {
        "type": "string",
        "minLength": 1,
        "description": "Your price source."
      },
      "coverage": {
        "type": "object",
        "properties": {
          "priced": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "The assets it priced."
          },
          "unpriced": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "asset": {
                  "type": "string"
                },
                "why": {
                  "type": "string",
                  "minLength": 1
                }
              },
              "required": [
                "asset",
                "why"
              ],
              "additionalProperties": false
            },
            "description": "Each asset it couldn't price, with the reason."
          }
        },
        "required": [
          "priced",
          "unpriced"
        ],
        "additionalProperties": false
      },
      "closed": {
        "description": "The market is closed, so an older price stands.",
        "type": "boolean",
        "const": true
      }
    },
    "required": [
      "usd",
      "as_of",
      "source",
      "coverage"
    ],
    "additionalProperties": false,
    "title": "A money view"
  },
  "room.bar": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.bar.schema.json",
    "$ref": "#/$defs/bar",
    "$defs": {
      "bar": {
        "type": "object",
        "properties": {
          "time": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "The bar's open time, in epoch ms."
          },
          "open": {
            "type": "number",
            "description": "The first price over the interval."
          },
          "high": {
            "type": "number",
            "description": "The highest price."
          },
          "low": {
            "type": "number",
            "description": "The lowest price."
          },
          "close": {
            "type": "number",
            "description": "The last price."
          },
          "volume": {
            "type": "number",
            "description": "The volume traded."
          }
        },
        "required": [
          "time",
          "open",
          "high",
          "low",
          "close",
          "volume"
        ],
        "additionalProperties": false,
        "title": "A bar",
        "description": "One candle over one interval, with its open time. Plain numbers. The room's body is a list of them, newest first."
      }
    }
  },
  "room.clock": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.clock.schema.json",
    "type": "object",
    "properties": {
      "interval": {
        "type": "string",
        "pattern": "^[1-9][0-9]*[smhdw]$",
        "description": "The interval, as in the room's name: a whole number followed by `s`, `m`, `h`, `d` or `w`, such as `5s` or `15m`. Months aren't allowed, since a month has no one length."
      },
      "time": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The tick's time, in epoch ms."
      }
    },
    "required": [
      "interval",
      "time"
    ],
    "additionalProperties": false,
    "title": "A clock tick"
  },
  "room.depth": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.depth.schema.json",
    "type": "object",
    "properties": {
      "bids": {
        "type": "array",
        "items": {
          "type": "array",
          "prefixItems": [
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            },
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            }
          ],
          "items": false,
          "minItems": 2,
          "maxItems": 2,
          "description": "`[price, size]`."
        },
        "description": "A list of `[price, size]`, best price first. Decimal strings, as in a quote."
      },
      "asks": {
        "type": "array",
        "items": {
          "type": "array",
          "prefixItems": [
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            },
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            }
          ],
          "items": false,
          "minItems": 2,
          "maxItems": 2,
          "description": "`[price, size]`."
        },
        "description": "A list of `[price, size]`, best price first. Decimal strings, as in a quote."
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The time this was true at the venue, in epoch ms."
      },
      "simulated": {
        "description": "Marks made-up data.",
        "type": "boolean"
      }
    },
    "required": [
      "bids",
      "asks",
      "as_of"
    ],
    "additionalProperties": false,
    "title": "The order book"
  },
  "room.journal": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.journal.schema.json",
    "anyOf": [
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "action.written_off"
          },
          "content": {
            "type": "object",
            "properties": {
              "action_id": {
                "type": "string"
              },
              "note": {
                "type": "string"
              }
            },
            "required": [
              "action_id",
              "note"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "action.written_off"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "adjustment.posted"
          },
          "content": {
            "type": "object",
            "properties": {
              "adjustment_id": {
                "type": "number"
              },
              "issue_id": {
                "type": "number"
              },
              "moved": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "approved_by": {
                "type": "string"
              }
            },
            "required": [
              "adjustment_id",
              "issue_id",
              "approved_by"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "adjustment.posted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "adjustment.proposed"
          },
          "content": {
            "type": "object",
            "properties": {
              "adjustment_id": {
                "type": "number"
              },
              "issue_id": {
                "type": "number"
              },
              "kind": {
                "type": "string"
              },
              "asset": {
                "type": "string"
              },
              "amount": {
                "type": "string"
              },
              "account": {
                "type": "string"
              },
              "explanation": {
                "type": "string"
              },
              "cites": {
                "type": "array",
                "items": {
                  "type": "string"
                }
              }
            },
            "required": [
              "adjustment_id",
              "issue_id",
              "kind",
              "explanation",
              "cites"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "adjustment.proposed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "adjustment.refused"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "reason": {
                "type": "string"
              }
            },
            "required": [
              "issue_id",
              "reason"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "adjustment.refused"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "adjustment.rejected"
          },
          "content": {
            "type": "object",
            "properties": {
              "adjustment_id": {
                "type": "number"
              },
              "issue_id": {
                "type": "number"
              },
              "note": {
                "type": "string"
              }
            },
            "required": [
              "adjustment_id",
              "issue_id"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "adjustment.rejected"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "agent.read"
          },
          "content": {
            "type": "object",
            "properties": {
              "tool": {
                "type": "string"
              },
              "input": {},
              "answer": {
                "description": "Cut at 64 KB."
              }
            },
            "required": [
              "tool",
              "input",
              "answer"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "agent.read"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "block.asked"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "title": {
                "type": "string"
              },
              "directions": {
                "type": "string"
              },
              "values": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {}
              },
              "deadline": {
                "type": "integer",
                "exclusiveMinimum": 0,
                "maximum": 9007199254740991,
                "description": "Epoch ms."
              },
              "to": {
                "type": "string",
                "enum": [
                  "scout",
                  "user"
                ]
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The block's stable id."
              }
            },
            "required": [
              "block",
              "values",
              "deadline",
              "to"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "block.asked"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "block.cant_say"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "formula": {
                "type": "string",
                "description": "The formula that gave no answer, as written."
              },
              "why": {
                "type": "string",
                "enum": [
                  "missing",
                  "deadline",
                  "gap",
                  "error"
                ],
                "description": "Why it gave no answer: a missing connection (`missing`), a deadline (`deadline`), a gap (`gap`), or an error (`error`)."
              },
              "code": {
                "type": "string",
                "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$",
                "description": "A stable code for the cause, beside `why`."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The block's stable id."
              }
            },
            "required": [
              "block",
              "formula",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "block.cant_say"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "block.failed"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "error": {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string"
                  },
                  "code": {
                    "type": "string",
                    "pattern": "^[a-z]+(\\.[a-z0-9_]+)+$"
                  },
                  "message": {
                    "type": "string"
                  }
                },
                "required": [
                  "kind",
                  "message"
                ],
                "additionalProperties": false
              },
              "to": {
                "type": "string",
                "enum": [
                  "scout",
                  "user"
                ],
                "description": "Who it went to: the scout, or `user` when the scout is down."
              },
              "title": {
                "type": "string"
              },
              "directions": {
                "type": "string"
              },
              "values": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {},
                "description": "What it read, marked as evidence."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The block's stable id."
              }
            },
            "required": [
              "block",
              "error",
              "to",
              "values"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "block.failed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "block.notified"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "title": {
                "type": "string"
              },
              "directions": {
                "type": "string"
              },
              "values": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {},
                "description": "What it read, marked as evidence."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The block's stable id."
              }
            },
            "required": [
              "block",
              "values"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "block.notified"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "block.unknown"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "type": {
                "type": "string"
              }
            },
            "required": [
              "block",
              "type"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "block.unknown"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "blocked"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "assets": {
                "$ref": "#/$defs/asset_list"
              },
              "reason": {
                "type": "string"
              }
            },
            "required": [
              "orb_id",
              "reason"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "blocked"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "chat"
          },
          "content": {
            "type": "object",
            "properties": {
              "text": {
                "type": "string"
              }
            },
            "required": [
              "text"
            ],
            "additionalProperties": false,
            "description": "Its mission is the entry's own column (journal rule 2), never its content."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "chat"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "checkin.due"
          },
          "content": {
            "type": "object",
            "properties": {
              "every_ms": {
                "type": "integer",
                "minimum": 60000,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "every_ms"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "checkin.due"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "connection.missed"
          },
          "content": {
            "type": "object",
            "properties": {
              "connection": {
                "type": "string"
              },
              "coins": {
                "type": "array",
                "items": {
                  "$ref": "#/$defs/asset_list"
                }
              }
            },
            "required": [
              "connection",
              "coins"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "connection.missed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "deployment.fitted"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 7.2a."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "deployment.fitted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "deployment.fitting"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 7.2a."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "deployment.fitting"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "deployment.refused"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 7.2a."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "deployment.refused"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "drill"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "drill": {}
            },
            "required": [
              "orb_id",
              "drill"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "drill"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "entry.levels"
          },
          "content": {
            "type": "object",
            "properties": {
              "mission_id": {
                "type": "number"
              },
              "stop": {
                "type": "string"
              },
              "target": {
                "type": "string"
              }
            },
            "required": [
              "mission_id"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "entry.levels"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "expectation.drifted"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "measure": {
                "type": "string",
                "enum": [
                  "slippage_bps",
                  "fill_seconds",
                  "unfilled_pct",
                  "stop_resting_seconds",
                  "bar_late_seconds"
                ]
              },
              "value": {
                "type": "number"
              },
              "normal": {
                "type": "number"
              },
              "limit": {
                "type": "number"
              }
            },
            "required": [
              "block",
              "measure",
              "value",
              "normal",
              "limit"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "expectation.drifted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "expectation.missed"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "measure": {
                "type": "string",
                "enum": [
                  "slippage_bps",
                  "fill_seconds",
                  "unfilled_pct",
                  "stop_resting_seconds",
                  "bar_late_seconds"
                ]
              },
              "value": {
                "description": "Null when a measure in seconds had no value by its limit (expectations rule 6).",
                "type": [
                  "number",
                  "null"
                ]
              },
              "normal": {
                "type": "number"
              },
              "limit": {
                "type": "number"
              },
              "by": {
                "type": "string",
                "enum": [
                  "limit",
                  "runs"
                ]
              },
              "drifts": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              "on_miss": {
                "type": "string",
                "enum": [
                  "note",
                  "issue",
                  "wake"
                ]
              }
            },
            "required": [
              "block",
              "measure",
              "value",
              "normal",
              "limit",
              "by",
              "on_miss"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "expectation.missed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "expectation.report"
          },
          "content": {
            "type": "object",
            "properties": {
              "deployment_id": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              "day": {
                "type": "string",
                "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
              },
              "measures": {
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "enum": [
                    "slippage_bps",
                    "fill_seconds",
                    "unfilled_pct",
                    "stop_resting_seconds",
                    "bar_late_seconds"
                  ]
                },
                "additionalProperties": {
                  "type": "object",
                  "properties": {
                    "met": {
                      "type": "integer",
                      "minimum": -9007199254740991,
                      "maximum": 9007199254740991
                    },
                    "drifted": {
                      "type": "integer",
                      "minimum": -9007199254740991,
                      "maximum": 9007199254740991
                    },
                    "missed": {
                      "type": "integer",
                      "minimum": -9007199254740991,
                      "maximum": 9007199254740991
                    },
                    "middle": {
                      "type": [
                        "number",
                        "null"
                      ]
                    },
                    "worst": {
                      "type": [
                        "number",
                        "null"
                      ]
                    }
                  },
                  "required": [
                    "met",
                    "drifted",
                    "missed",
                    "middle",
                    "worst"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "deployment_id",
              "day",
              "measures"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "expectation.report"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "fill"
          },
          "content": {
            "type": "object",
            "properties": {
              "action_id": {
                "type": "string"
              },
              "mission_id": {
                "type": "number"
              },
              "assets": {
                "$ref": "#/$defs/asset_list"
              },
              "trade": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {},
                "description": "A trade, as its mode's own JSON."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount",
                "description": "What filled, in the units the books keep the position in."
              },
              "price": {
                "type": "string"
              },
              "fee": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "pnl": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "moved": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              },
              "simulated": {
                "type": "boolean"
              },
              "basis": {
                "description": "What a simulated fill was priced from.",
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {}
              },
              "gap": {
                "description": "A resting order decided across a gap in the bars.",
                "type": "boolean"
              }
            },
            "required": [
              "action_id",
              "mission_id",
              "assets",
              "trade",
              "qty",
              "price",
              "simulated"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "fill"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "fill.not_applied"
          },
          "content": {
            "type": "object",
            "properties": {
              "action_id": {
                "type": "string"
              },
              "reason": {
                "type": "string"
              },
              "said": {}
            },
            "required": [
              "action_id",
              "reason",
              "said"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "fill.not_applied"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "issue.chat"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "text": {
                "type": "string"
              }
            },
            "required": [
              "issue_id",
              "text"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "issue.chat"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "issue.failed"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "reason": {
                "type": "string"
              },
              "through_seq": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "issue_id",
              "reason",
              "through_seq"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "issue.failed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "issue.opened"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "kind": {
                "type": "string"
              },
              "summary": {
                "type": "string"
              }
            },
            "required": [
              "issue_id",
              "kind",
              "summary"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "issue.opened"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "issue.resolved"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "why": {
                "type": "string"
              }
            },
            "required": [
              "issue_id",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "issue.resolved"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "issue.said"
          },
          "content": {
            "type": "object",
            "properties": {
              "issue_id": {
                "type": "number"
              },
              "text": {
                "type": "string"
              },
              "through_seq": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "issue_id",
              "text",
              "through_seq"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "issue.said"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "kill"
          },
          "content": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "reason": {
                "type": "string"
              },
              "scope": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "tradespace"
                      }
                    },
                    "required": [
                      "kind"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "enum": [
                          "sector",
                          "orb",
                          "strategy",
                          "mission"
                        ]
                      },
                      "id": {
                        "type": "integer",
                        "minimum": -9007199254740991,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "kind",
                      "id"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "kind": {
                        "type": "string",
                        "const": "release"
                      },
                      "hash": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "required": [
                      "kind",
                      "hash"
                    ],
                    "additionalProperties": false
                  }
                ]
              },
              "level": {
                "type": "string",
                "enum": [
                  "reduce",
                  "flatten",
                  "freeze"
                ]
              },
              "why": {
                "type": "string"
              }
            },
            "required": [
              "id",
              "reason",
              "scope",
              "level",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "kill"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "kill.lifted"
          },
          "content": {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "why": {
                "type": "string"
              }
            },
            "required": [
              "id",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "kill.lifted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "mission.closed"
          },
          "content": {
            "type": "object",
            "properties": {
              "realized": {
                "anyOf": [
                  {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "amount": {
                          "type": "string",
                          "pattern": "^-?\\d+$",
                          "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                        },
                        "asset": {
                          "type": "string",
                          "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                          "description": "The asset, named `type:address`, such as `binance:SOL`."
                        },
                        "decimals": {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 36,
                          "description": "How many decimal places the asset has."
                        }
                      },
                      "required": [
                        "amount",
                        "asset",
                        "decimals"
                      ],
                      "additionalProperties": false,
                      "title": "An amount"
                    }
                  },
                  {
                    "type": "null"
                  }
                ],
                "description": "One amount per quote asset, or null when the venue hasn't said."
              },
              "by": {
                "type": "string",
                "enum": [
                  "block",
                  "scout",
                  "user",
                  "kill",
                  "venue_order"
                ]
              }
            },
            "required": [
              "realized",
              "by"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "mission.closed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "mission.closing"
          },
          "content": {
            "type": "object",
            "properties": {
              "by": {
                "type": "string",
                "enum": [
                  "block",
                  "scout",
                  "user",
                  "kill"
                ]
              },
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "kill": {
                "type": "string"
              }
            },
            "required": [
              "by"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "mission.closing"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "mission.live"
          },
          "content": {
            "type": "object",
            "properties": {
              "fill": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991,
                "description": "The seq of the first `fill` entry."
              }
            },
            "required": [
              "fill"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "mission.live"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "mission.started"
          },
          "content": {
            "type": "object",
            "properties": {
              "deployment_id": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              "version": {
                "type": "string",
                "description": "The strategy's version."
              },
              "lane": {
                "type": "object",
                "propertyNames": {
                  "type": "string"
                },
                "additionalProperties": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                "description": "Each trade connection's orb."
              }
            },
            "required": [
              "deployment_id",
              "version",
              "lane"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "mission.started"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "order.modified"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.2`."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The block's stable id."
              },
              "connection": {
                "type": "string",
                "minLength": 1,
                "description": "The trade connection whose `out` modifiers changed the order."
              },
              "ask": {
                "type": "string",
                "minLength": 1,
                "description": "The ask id sent to the door."
              },
              "asked": {
                "description": "The order the block asked for, before modifiers."
              },
              "sent": {
                "description": "The order sent, after modifiers."
              }
            },
            "required": [
              "block",
              "connection",
              "ask",
              "asked",
              "sent"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "order.modified"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "policy.changed"
          },
          "content": {
            "type": "object",
            "properties": {
              "scope": {
                "type": "object",
                "properties": {
                  "kind": {
                    "type": "string",
                    "enum": [
                      "sector",
                      "orb"
                    ]
                  },
                  "id": {
                    "type": "integer",
                    "minimum": -9007199254740991,
                    "maximum": 9007199254740991
                  }
                },
                "required": [
                  "kind",
                  "id"
                ],
                "additionalProperties": false
              },
              "policy": {}
            },
            "required": [
              "scope",
              "policy"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "policy.changed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "position.dust"
          },
          "content": {
            "type": "object",
            "properties": {
              "mission_id": {
                "type": "number"
              },
              "moved": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "why": {
                "type": "string"
              }
            },
            "required": [
              "mission_id",
              "moved",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "position.dust"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.accepted"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "moved": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              }
            },
            "required": [
              "orb_id",
              "moved"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.accepted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.baseline"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "balances": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              },
              "lines": {
                "type": "array",
                "items": {
                  "type": "string"
                }
              },
              "as_of": {
                "type": "number"
              }
            },
            "required": [
              "orb_id",
              "balances",
              "as_of"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.baseline"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.day_closed"
          },
          "content": {
            "type": "object",
            "properties": {
              "date": {
                "type": "string"
              },
              "agrees": {
                "type": "boolean"
              },
              "adjustments": {
                "type": "number"
              },
              "open": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "issue_id": {
                      "type": "number"
                    },
                    "summary": {
                      "type": "string"
                    },
                    "open_days": {
                      "type": "number"
                    }
                  },
                  "required": [
                    "issue_id",
                    "summary",
                    "open_days"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "date",
              "agrees",
              "adjustments",
              "open"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.day_closed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.disputed"
          },
          "content": {
            "type": "object",
            "properties": {
              "mission_id": {
                "type": "number"
              },
              "ours": {
                "type": "string"
              },
              "venue": {
                "type": "string"
              },
              "as_of": {
                "type": "number"
              }
            },
            "required": [
              "mission_id",
              "ours",
              "venue",
              "as_of"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.disputed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.dust"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "moved": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "usd": {
                "type": "string"
              }
            },
            "required": [
              "orb_id",
              "moved",
              "usd"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.dust"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.position"
          },
          "content": {
            "type": "object",
            "properties": {
              "mission_id": {
                "type": "number"
              },
              "moved": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^-?\\d+$",
                    "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                  },
                  "asset": {
                    "type": "string",
                    "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                    "description": "The asset, named `type:address`, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 36,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "title": "An amount"
              },
              "why": {
                "type": "string"
              }
            },
            "required": [
              "mission_id",
              "moved",
              "why"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.position"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.posted"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "line": {}
            },
            "required": [
              "orb_id",
              "line"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.posted"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "reconcile.unexplained"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "asset": {
                "type": "string"
              },
              "expected": {
                "type": "string"
              },
              "reported": {
                "type": "string"
              },
              "as_of": {
                "type": "number"
              }
            },
            "required": [
              "orb_id",
              "asset",
              "expected",
              "reported",
              "as_of"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "reconcile.unexplained"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "refused"
          },
          "content": {
            "type": "object",
            "properties": {
              "mission_id": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ]
              },
              "effect": {
                "type": "string",
                "enum": [
                  "open",
                  "close",
                  "stop",
                  "cancel"
                ]
              },
              "step": {
                "type": "string"
              },
              "reason": {
                "type": "string"
              }
            },
            "anyOf": [
              {
                "required": [
                  "side"
                ]
              },
              {
                "required": [
                  "effect"
                ]
              }
            ],
            "required": [
              "mission_id",
              "step",
              "reason"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "refused"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "review.done"
          },
          "content": {
            "type": "object",
            "properties": {
              "text": {
                "type": "string"
              },
              "through_seq": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "text",
              "through_seq"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "review.done"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "scout.answered"
          },
          "content": {
            "type": "object",
            "properties": {
              "tool": {
                "type": "string"
              },
              "input": {},
              "changed": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The block's number, such as `1.3a`."
                }
              },
              "refused": {
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "block": {
                      "type": "string",
                      "minLength": 1,
                      "description": "The block's number, such as `1.3a`."
                    },
                    "reason": {
                      "type": "string"
                    }
                  },
                  "required": [
                    "block",
                    "reason"
                  ],
                  "additionalProperties": false
                }
              }
            },
            "required": [
              "tool",
              "input",
              "changed",
              "refused"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "scout.answered"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "scout.failed"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 6.7b."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "scout.failed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "scout.said"
          },
          "content": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "analysis",
                  "confidence",
                  "reflection",
                  "reply"
                ]
              },
              "text": {
                "type": "string"
              },
              "confidence": {
                "type": "number",
                "minimum": 0,
                "maximum": 1
              }
            },
            "required": [
              "kind",
              "text"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "scout.said"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "secret.stored"
          },
          "content": {
            "type": "object",
            "properties": {
              "orb_id": {
                "type": "number"
              },
              "thread": {
                "type": "string"
              },
              "name": {
                "type": "string"
              }
            },
            "required": [
              "orb_id",
              "thread",
              "name"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "secret.stored"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "template.approved"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 7.2b."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "template.approved"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "template.proposed"
          },
          "content": {
            "type": "object",
            "properties": {
              "base_version": {
                "type": "string"
              },
              "patch": {
                "type": "array",
                "items": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {}
                },
                "description": "A JSON Patch."
              },
              "hash": {
                "type": "string"
              },
              "check": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "passed": {
                        "type": "boolean",
                        "const": true,
                        "description": "The file passed every check."
                      },
                      "names": {
                        "type": "object",
                        "propertyNames": {
                          "type": "string"
                        },
                        "additionalProperties": {
                          "type": "object",
                          "propertyNames": {
                            "type": "string"
                          },
                          "additionalProperties": {}
                        },
                        "description": "Every name a formula in this file can read, by its path, such as `sol.latest.body.close`, each with its JSON Schema from the surface: each connection's `latest`, `range`, `as_of` and `age`, `self`, `event`, what each `$()` reads, and each block's store. What an editor and the scout complete and type-check from ([connections](/reference/composer/connections#the-type-of-every-name))."
                      }
                    },
                    "required": [
                      "passed",
                      "names"
                    ],
                    "additionalProperties": false,
                    "title": "passed"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "passed": {
                        "type": "boolean",
                        "const": false,
                        "description": "Refused."
                      },
                      "refusals": {
                        "minItems": 1,
                        "type": "array",
                        "items": {
                          "type": "object",
                          "properties": {
                            "block": {
                              "anyOf": [
                                {
                                  "type": "string",
                                  "pattern": "^[0-9]+[a-z]?([.\\u00B7][0-9]+[a-z]?)*$"
                                },
                                {
                                  "type": "null"
                                }
                              ],
                              "description": "The block's or group's number, such as `1.3a` or `1a.1`, or null for the file's top."
                            },
                            "pointer": {
                              "type": "string",
                              "description": "A JSON Pointer to the part refused, such as `/tree/children/1/fields/qty`."
                            },
                            "reason": {
                              "type": "string",
                              "minLength": 1,
                              "description": "Why, in plain words."
                            }
                          },
                          "required": [
                            "block",
                            "pointer",
                            "reason"
                          ],
                          "additionalProperties": false
                        },
                        "description": "Every refusal, each with its block's number and the reason."
                      }
                    },
                    "required": [
                      "passed",
                      "refusals"
                    ],
                    "additionalProperties": false,
                    "title": "refused"
                  }
                ],
                "title": "What check gives back",
                "description": "Passed, or every refusal with its block's number and the reason."
              },
              "evidence": {
                "description": "The seqs of the entries it rests on.",
                "type": "array",
                "items": {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                }
              }
            },
            "required": [
              "base_version",
              "patch",
              "hash",
              "check"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "template.proposed"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "template.rejected"
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {},
            "description": "Build plan 7.2b."
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "template.rejected"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "tool.answered"
          },
          "content": {
            "type": "object",
            "properties": {
              "connection": {
                "type": "string"
              },
              "tool": {
                "type": "string"
              },
              "input": {},
              "answer": {
                "description": "Cut at 64 KB."
              }
            },
            "required": [
              "connection",
              "tool",
              "input",
              "answer"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "tool.answered"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "user.answered"
          },
          "content": {
            "type": "object",
            "properties": {
              "block": {
                "type": "string",
                "minLength": 1,
                "description": "The block's number, such as `1.3a`."
              },
              "answer": {
                "type": "string",
                "enum": [
                  "yes",
                  "no"
                ]
              }
            },
            "required": [
              "block",
              "answer"
            ],
            "additionalProperties": false
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "user.answered"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "thread",
                  "composer",
                  "scout",
                  "compliance",
                  "door",
                  "policy",
                  "user",
                  "host"
                ]
              },
              "id": {
                "type": "string"
              }
            },
            "required": [
              "kind"
            ],
            "additionalProperties": false,
            "description": "Who wrote it, as `{ kind }`, with `id` for a thread."
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "const": "user.feedback"
          },
          "content": {
            "type": "object",
            "properties": {
              "about": {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              "rating": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "up",
                      "down"
                    ]
                  },
                  {
                    "type": "null"
                  }
                ]
              },
              "comment": {
                "anyOf": [
                  {
                    "type": "string",
                    "maxLength": 2000
                  },
                  {
                    "type": "null"
                  }
                ]
              }
            },
            "required": [
              "about",
              "rating",
              "comment"
            ],
            "additionalProperties": false,
            "not": {
              "properties": {
                "rating": {
                  "type": "null"
                },
                "comment": {
                  "type": "null"
                }
              },
              "required": [
                "rating",
                "comment"
              ]
            }
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "user.feedback"
      },
      {
        "type": "object",
        "properties": {
          "id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "sector_id": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991
          },
          "mission_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The mission it belongs to, or null."
          },
          "deployment_id": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ],
            "description": "The deployment it is about while fitting, or null."
          },
          "seq": {
            "type": "integer",
            "minimum": -9007199254740991,
            "maximum": 9007199254740991,
            "description": "Its order in its sector."
          },
          "at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "visible_at": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          },
          "by": {
            "type": "object",
            "properties": {
              "kind": {
                "type": "string",
                "const": "thread"
              },
              "id": {
                "type": "string",
                "minLength": 1
              }
            },
            "required": [
              "kind",
              "id"
            ],
            "additionalProperties": false
          },
          "cause": {
            "description": "The id of what led to it, or null.",
            "type": [
              "string",
              "null"
            ]
          },
          "type": {
            "type": "string",
            "pattern": "^[a-z0-9][a-z0-9-]*\\.[a-z][a-z0-9_.]*$",
            "not": {
              "enum": [
                "mission.started",
                "mission.live",
                "mission.closing",
                "mission.closed",
                "checkin.due",
                "block.cant_say",
                "connection.missed",
                "block.unknown",
                "block.notified",
                "block.asked",
                "block.failed",
                "scout.said",
                "scout.answered",
                "agent.read",
                "tool.answered",
                "template.proposed",
                "expectation.drifted",
                "expectation.missed",
                "expectation.report",
                "user.answered",
                "user.feedback",
                "blocked",
                "refused",
                "fill",
                "fill.not_applied",
                "action.written_off",
                "entry.levels",
                "position.dust",
                "kill",
                "kill.lifted",
                "policy.changed",
                "drill",
                "chat",
                "issue.opened",
                "issue.resolved",
                "issue.chat",
                "issue.said",
                "issue.failed",
                "review.done",
                "adjustment.proposed",
                "adjustment.refused",
                "adjustment.posted",
                "adjustment.rejected",
                "reconcile.baseline",
                "reconcile.posted",
                "reconcile.position",
                "reconcile.dust",
                "reconcile.unexplained",
                "reconcile.disputed",
                "reconcile.accepted",
                "reconcile.day_closed",
                "secret.stored",
                "scout.failed",
                "deployment.fitting",
                "deployment.fitted",
                "deployment.refused",
                "template.approved",
                "template.rejected"
              ]
            },
            "description": "`<thread>.<name>`, a type the thread declares in `contributes.journal_types`."
          },
          "content": {
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          }
        },
        "required": [
          "id",
          "sector_id",
          "mission_id",
          "deployment_id",
          "seq",
          "at",
          "visible_at",
          "by",
          "cause",
          "type",
          "content"
        ],
        "additionalProperties": false,
        "title": "a thread's own type"
      }
    ],
    "title": "A journal entry",
    "description": "One entry of a sector's journal, as written.",
    "$defs": {
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "room.orders-report": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.orders-report.schema.json",
    "$ref": "#/$defs/report",
    "$defs": {
      "report": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string",
            "description": "The same."
          },
          "state": {
            "type": "string",
            "enum": [
              "filled",
              "cancelled",
              "rejected",
              "resting",
              "not_found"
            ],
            "description": "Where the order is."
          },
          "filled": {
            "description": "The running total.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "price": {
            "description": "The fill's price.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d+)?$"
          },
          "fee": {
            "description": "The fill's fee.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "pnl": {
            "description": "The fill's profit or loss.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "moved": {
            "description": "What it moved.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "at": {
            "description": "When.",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "reason": {
            "description": "Why, in the venue's words, for an order it rejected.",
            "type": "string"
          },
          "side": {
            "description": "The side the venue says it traded. The door checks it against what it sent.",
            "type": "string"
          },
          "assets": {
            "description": "The list the venue says it traded. The door checks it against what it sent.",
            "$ref": "#/$defs/asset_list"
          },
          "basis": {
            "description": "What a simulated fill was priced from, such as the bar or the quote, for the record.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "gap": {
            "description": "A simulated stop that filled past its trigger, because the price gapped over it.",
            "type": "boolean"
          }
        },
        "required": [
          "action_id",
          "state"
        ],
        "additionalProperties": false,
        "title": "A report",
        "description": "What a thread says about an action."
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "room.quote": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.quote.schema.json",
    "type": "object",
    "properties": {
      "bid": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ],
        "description": "A decimal string. `null` for an empty side."
      },
      "bid_size": {
        "description": "A decimal string. `null` if unknown.",
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ]
      },
      "ask": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ],
        "description": "A decimal string. `null` for an empty side."
      },
      "ask_size": {
        "description": "A decimal string. `null` if unknown.",
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ]
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Required. The time this was true at the venue, in epoch ms."
      },
      "size": {
        "description": "Echoed when asked.",
        "type": "string",
        "pattern": "^\\d+(\\.\\d{1,18})?$"
      },
      "closed": {
        "description": "`true` when the market isn't trading.",
        "type": "boolean"
      },
      "simulated": {
        "description": "Marks made-up data.",
        "type": "boolean"
      }
    },
    "required": [
      "bid",
      "ask",
      "as_of"
    ],
    "additionalProperties": false,
    "title": "A quote"
  },
  "room.statement": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "room.statement.schema.json",
    "$ref": "#/$defs/statement",
    "$defs": {
      "statement": {
        "type": "object",
        "properties": {
          "as_of": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "The moment it is of."
          },
          "next": {
            "description": "Where the next statement starts.",
            "type": "string"
          },
          "balances": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            },
            "description": "What the account holds."
          },
          "positions": {
            "description": "Its positions, if the platform has them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "assets": {
                  "$ref": "#/$defs/asset_list"
                },
                "side": {
                  "type": "string",
                  "enum": [
                    "long",
                    "short"
                  ]
                },
                "qty": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              },
              "required": [
                "assets",
                "side",
                "qty"
              ],
              "additionalProperties": false
            }
          },
          "open_orders": {
            "description": "Its orders still open.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "client_id": {
                  "type": "string"
                }
              },
              "required": [
                "client_id"
              ],
              "additionalProperties": {}
            }
          },
          "address": {
            "description": "The account's address on its network, when it has one.",
            "type": [
              "string",
              "null"
            ]
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "fees": {
            "description": "The account's fee rates, in basis points (100 is 1%), when the venue says them. A maker order waits in the book; a taker order fills against one already there.",
            "type": "object",
            "properties": {
              "maker_bps": {
                "type": "number"
              },
              "taker_bps": {
                "type": "number"
              },
              "fee_in": {
                "description": "What a fee is taken in: what the trade received, or the quote asset.",
                "type": "string",
                "enum": [
                  "received",
                  "quote"
                ]
              }
            },
            "additionalProperties": false
          },
          "lines": {
            "description": "The venue's own record since `after`: trades, fees, funding, liquidations, transfers.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string"
                },
                "at": {
                  "type": "number"
                },
                "client_id": {
                  "description": "The Agentix action id, sent with every order as the platform's own order id. It matches a line to an action. 32 characters or fewer.",
                  "type": "string"
                },
                "kind": {
                  "type": "string",
                  "description": "The platform's own word, such as `trade`, `funding` or `liquidation`. Agentix keeps no list of kinds."
                },
                "moved": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^-?\\d+$",
                        "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                      },
                      "asset": {
                        "type": "string",
                        "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                        "description": "The asset, named `type:address`, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 36,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "title": "An amount"
                  },
                  "description": "The amounts the line moved."
                },
                "note": {
                  "type": "string"
                }
              },
              "required": [
                "id",
                "kind",
                "moved"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "as_of",
          "balances"
        ],
        "additionalProperties": false,
        "title": "A statement"
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "scout.fill.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.fill.input.schema.json",
    "type": "object",
    "properties": {
      "selector": {
        "type": "string",
        "description": "A block selector."
      },
      "name": {
        "type": "string"
      },
      "value": {}
    },
    "required": [
      "selector",
      "name",
      "value"
    ],
    "additionalProperties": false,
    "title": "fill, input"
  },
  "scout.fill.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.fill.output.schema.json",
    "type": "object",
    "properties": {
      "changed": {
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "refused": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "block": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            }
          },
          "required": [
            "block",
            "reason"
          ],
          "additionalProperties": false
        }
      }
    },
    "required": [
      "changed",
      "refused"
    ],
    "additionalProperties": false,
    "title": "fill, output"
  },
  "scout.read.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.read.input.schema.json",
    "type": "object",
    "properties": {
      "selector": {
        "type": "string",
        "description": "A block selector."
      }
    },
    "required": [
      "selector"
    ],
    "additionalProperties": false,
    "title": "read, input"
  },
  "scout.read.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.read.output.schema.json",
    "anyOf": [
      {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "number": {
              "type": "string"
            },
            "title": {
              "type": "string"
            },
            "type": {
              "type": "string"
            },
            "tags": {
              "type": "array",
              "items": {
                "type": "string"
              }
            },
            "state": {
              "type": "string",
              "enum": [
                "idle",
                "listening",
                "waiting",
                "passed",
                "spent",
                "locked",
                "failed"
              ]
            },
            "active": {
              "type": "boolean"
            },
            "runs": {
              "type": "integer",
              "minimum": 0
            },
            "store": {
              "type": "object",
              "additionalProperties": true
            },
            "passed_at": {
              "type": "integer"
            },
            "fields": {
              "type": "object",
              "additionalProperties": true
            },
            "trace": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "mission": {
                    "type": "integer"
                  },
                  "block": {
                    "type": "string"
                  },
                  "id": {
                    "type": "string"
                  },
                  "coin": {
                    "type": "string"
                  },
                  "from": {
                    "type": "string",
                    "enum": [
                      "idle",
                      "listening",
                      "waiting",
                      "passed",
                      "spent",
                      "locked",
                      "failed"
                    ]
                  },
                  "to": {
                    "type": "string",
                    "enum": [
                      "idle",
                      "listening",
                      "waiting",
                      "passed",
                      "spent",
                      "locked",
                      "failed"
                    ]
                  }
                },
                "required": [
                  "mission",
                  "block",
                  "from",
                  "to"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "number",
            "type",
            "tags",
            "state",
            "active",
            "runs",
            "store",
            "fields",
            "trace"
          ],
          "additionalProperties": false
        }
      },
      {
        "type": "object",
        "properties": {
          "error": {
            "type": "string"
          }
        },
        "required": [
          "error"
        ],
        "additionalProperties": false
      }
    ],
    "title": "read, output"
  },
  "scout.select.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.select.input.schema.json",
    "type": "object",
    "properties": {
      "selector": {
        "type": "string",
        "description": "A block selector."
      }
    },
    "required": [
      "selector"
    ],
    "additionalProperties": false,
    "title": "select, input"
  },
  "scout.select.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.select.output.schema.json",
    "anyOf": [
      {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "number": {
              "type": "string"
            },
            "title": {
              "type": [
                "string",
                "null"
              ]
            },
            "type": {
              "type": "string"
            },
            "state": {
              "type": "string",
              "enum": [
                "idle",
                "listening",
                "waiting",
                "passed",
                "spent",
                "locked",
                "failed"
              ]
            }
          },
          "required": [
            "number",
            "title",
            "type",
            "state"
          ],
          "additionalProperties": false
        }
      },
      {
        "type": "object",
        "properties": {
          "error": {
            "type": "string"
          }
        },
        "required": [
          "error"
        ],
        "additionalProperties": false
      }
    ],
    "title": "select, output"
  },
  "scout.set.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.set.input.schema.json",
    "type": "object",
    "properties": {
      "selector": {
        "type": "string",
        "description": "A block selector."
      },
      "property": {
        "type": "string"
      },
      "value": {}
    },
    "required": [
      "selector",
      "property",
      "value"
    ],
    "additionalProperties": false,
    "title": "set, input"
  },
  "scout.set.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "scout.set.output.schema.json",
    "type": "object",
    "properties": {
      "changed": {
        "type": "array",
        "items": {
          "type": "string"
        }
      },
      "refused": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "block": {
              "type": "string"
            },
            "reason": {
              "type": "string"
            }
          },
          "required": [
            "block",
            "reason"
          ],
          "additionalProperties": false
        }
      }
    },
    "required": [
      "changed",
      "refused"
    ],
    "additionalProperties": false,
    "title": "set, output"
  },
  "spot.order": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "spot.order.schema.json",
    "type": "object",
    "properties": {
      "spot": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty"
            ],
            "additionalProperties": false,
            "title": "market, by quantity",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "const": "buy",
                "description": "`buy`. Only a buy spends a set amount."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "quote_qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the quote to spend. A market buy only."
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "quote_qty"
            ],
            "additionalProperties": false,
            "title": "market, by what to spend"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "limit",
                "description": "Which order this is: `limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              },
              "post_only": {
                "description": "Refuse a limit that would fill at once.",
                "type": "boolean"
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "price"
            ],
            "additionalProperties": false,
            "title": "limit",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss",
                "description": "Which order this is: `stop_loss`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "stop_loss"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss_limit",
                "description": "Which order this is: `stop_loss_limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "stop_loss_limit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit",
                "description": "Which order this is: `take_profit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "take_profit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit_limit",
                "description": "Which order this is: `take_profit_limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "take_profit_limit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "const": "sell",
                "description": "`sell`. An oco guards what is held."
              },
              "type": {
                "type": "string",
                "const": "oco",
                "description": "Which order this is: `oco`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "stop_loss": {
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false,
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false,
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "stop_loss",
              "take_profit"
            ],
            "additionalProperties": false,
            "title": "oco"
          }
        ],
        "description": "The order. Its `type` decides which fields it needs."
      }
    },
    "required": [
      "spot"
    ],
    "additionalProperties": false,
    "title": "The spot order",
    "description": "One shape for every order in spot mode. Its type says which fields it needs."
  },
  "strategy": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "strategy.schema.json",
    "type": "object",
    "properties": {
      "agentix": {
        "type": "number",
        "const": 1,
        "description": "The file format's number."
      },
      "name": {
        "type": "string",
        "pattern": "^[a-z0-9-]+$",
        "description": "Lowercase letters, digits and `-`."
      },
      "directions": {
        "description": "How the user trades, in their own words. The scout reads it.",
        "type": "string"
      },
      "explore": {
        "description": "How often to check whether to start an exploration, such as `{ \"every\": \"2s\" }`, or `once`: one exploration in the deployment's life. Read once, at deploy, and it can be changed for one deployment without a new version.",
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "every": {
                "type": "string",
                "pattern": "^[1-9][0-9]*[smhdw]$",
                "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
              }
            },
            "required": [
              "every"
            ],
            "additionalProperties": false
          },
          {
            "type": "string",
            "const": "once"
          }
        ]
      },
      "connections": {
        "type": "object",
        "propertyNames": {
          "type": "string",
          "pattern": "^[a-z][a-z0-9_]*$",
          "not": {
            "enum": [
              "self",
              "event"
            ]
          },
          "description": "Lowercase letters, digits and `_`, starting with a letter, and never `self` or `event`."
        },
        "additionalProperties": {
          "anyOf": [
            {
              "type": "object",
              "properties": {
                "value": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {},
                  "description": "A JSON Schema for the value."
                },
                "set_by": {
                  "type": "string",
                  "const": "written",
                  "description": "Fixed in the file."
                },
                "is": {
                  "description": "The value."
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "value",
                "set_by",
                "is"
              ],
              "additionalProperties": false,
              "title": "value, written"
            },
            {
              "type": "object",
              "properties": {
                "value": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {},
                  "description": "A JSON Schema for the value."
                },
                "set_by": {
                  "type": "string",
                  "const": "open",
                  "description": "Filled by the user or the scout before deploy."
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "value",
                "set_by"
              ],
              "additionalProperties": false,
              "title": "value, open"
            },
            {
              "type": "object",
              "properties": {
                "value": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {},
                  "description": "A JSON Schema for the value."
                },
                "set_by": {
                  "type": "string",
                  "const": "scout",
                  "description": "Picked by the scout when a block asks, inside the schema's bounds."
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "value",
                "set_by"
              ],
              "additionalProperties": false,
              "title": "value, scout"
            },
            {
              "type": "object",
              "properties": {
                "room": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The room's name, with `{assets}` in place of the list of assets."
                },
                "assets": {
                  "description": "The lists of assets, one room per list. At most 1,000.",
                  "minItems": 1,
                  "maxItems": 1000,
                  "type": "array",
                  "items": {
                    "minItems": 1,
                    "type": "array",
                    "items": {
                      "type": "string",
                      "minLength": 1
                    },
                    "description": "One list of assets, by full name, such as `[binance:SOL, binance:USDT]`."
                  }
                },
                "last": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 9007199254740991,
                  "description": "How many items it wants. Required."
                },
                "wake": {
                  "description": "When its messages wake a block. `each` when left out.",
                  "anyOf": [
                    {
                      "type": "string",
                      "const": "each"
                    },
                    {
                      "type": "object",
                      "properties": {
                        "every": {
                          "type": "string",
                          "pattern": "^[1-9][0-9]*[smhdw]$",
                          "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                        }
                      },
                      "required": [
                        "every"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "all": {
                          "type": "string",
                          "pattern": "^[1-9][0-9]*[smhdw]$",
                          "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                        }
                      },
                      "required": [
                        "all"
                      ],
                      "additionalProperties": false
                    }
                  ]
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "room",
                "last"
              ],
              "additionalProperties": false,
              "title": "room"
            },
            {
              "type": "object",
              "properties": {
                "function": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The tool's name, such as `indicators.sma`."
                },
                "when": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$",
                  "not": {
                    "enum": [
                      "self",
                      "event"
                    ]
                  },
                  "description": "The room connection it follows."
                },
                "input": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula giving the tool's input."
                },
                "deadline": {
                  "description": "How long to wait for the answer. 2 seconds when left out.",
                  "type": "string",
                  "pattern": "^[1-9][0-9]*[smhdw]$"
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "function",
                "when",
                "input"
              ],
              "additionalProperties": false,
              "title": "function"
            },
            {
              "type": "object",
              "properties": {
                "trade": {
                  "type": "string",
                  "minLength": 1,
                  "description": "The trading thread."
                },
                "mode": {
                  "type": "string",
                  "const": "spot",
                  "description": "The portfolio mode."
                },
                "assets": {
                  "description": "The spot order's list, `[base, quote]`. Refused inside a group with `each`, whose copy gives its own.",
                  "minItems": 2,
                  "maxItems": 2,
                  "type": "array",
                  "items": {
                    "type": "string",
                    "minLength": 1
                  }
                },
                "in_test": {
                  "description": "How a block that reads this behaves in a test that can't supply it. Left out, such a test is refused.",
                  "type": "string",
                  "enum": [
                    "pass",
                    "block"
                  ]
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "trade",
                "mode"
              ],
              "additionalProperties": false,
              "title": "trade, spot"
            },
            {
              "type": "object",
              "properties": {
                "channel": {
                  "type": "string",
                  "const": "scout",
                  "description": "The scout's connection, under its fixed name: a block's question leaves by it, and the scout's tool calls arrive by it."
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    },
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "channel"
              ],
              "additionalProperties": false,
              "title": "scout"
            },
            {
              "type": "object",
              "properties": {
                "channel": {
                  "type": "string",
                  "const": "journal",
                  "description": "The journal's connection, under its fixed name: a block's note leaves by it."
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "out": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "channel"
              ],
              "additionalProperties": false,
              "title": "journal"
            },
            {
              "type": "object",
              "properties": {
                "channel": {
                  "type": "string",
                  "const": "mission",
                  "description": "The mission's connection, under its fixed name: a mission's start arrives by it."
                },
                "modifiers": {
                  "type": "object",
                  "properties": {
                    "in": {
                      "type": "array",
                      "items": {
                        "type": "string",
                        "minLength": 1
                      }
                    }
                  },
                  "additionalProperties": false,
                  "description": "CEL formulas run in order on data crossing this connection (`data` is the crossing value)."
                }
              },
              "required": [
                "channel"
              ],
              "additionalProperties": false,
              "title": "mission"
            }
          ],
          "title": "A connection",
          "description": "A named source the blocks read: a value, a room, a tool's answer, or the thread its orders go to; or the scout, the journal or the mission, under their fixed names."
        },
        "description": "Name → connection."
      },
      "tree": {
        "description": "One group, holding blocks and groups.",
        "$ref": "#/$defs/group"
      }
    },
    "required": [
      "agentix",
      "name",
      "connections",
      "tree"
    ],
    "additionalProperties": false,
    "title": "The strategy file",
    "description": "One strategy: its connections and its tree of blocks.",
    "$defs": {
      "__schema0": {
        "type": "object",
        "properties": {
          "type": {
            "type": "string",
            "const": "line",
            "description": "`line`: its children run in order; when one passes, the next listens."
          },
          "title": {
            "type": "string",
            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
          },
          "each": {
            "description": "A room connection: one copy of this group per list of assets on it.",
            "type": "string",
            "pattern": "^[a-z][a-z0-9_]*$",
            "not": {
              "enum": [
                "self",
                "event"
              ]
            }
          },
          "copied_from": {
            "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
            "type": "object",
            "properties": {
              "version": {
                "type": "string",
                "minLength": 1
              },
              "path": {
                "type": "string"
              }
            },
            "required": [
              "version",
              "path"
            ],
            "additionalProperties": false
          },
          "children": {
            "minItems": 1,
            "type": "array",
            "items": {
              "$ref": "#/$defs/node"
            },
            "description": "Blocks and groups, in order."
          },
          "id": {
            "type": "string",
            "minLength": 1,
            "description": "The node's stable id, unique in the file."
          }
        },
        "required": [
          "type",
          "children"
        ],
        "additionalProperties": false,
        "title": "line"
      },
      "node": {
        "anyOf": [
          {
            "$ref": "#/$defs/block"
          },
          {
            "$ref": "#/$defs/group"
          }
        ]
      },
      "block": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "logic",
                "description": "`logic`: runs a CEL formula; `true` passes."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "pass": {
                "description": "`true` passes. Left out, it passes when its turn comes and its ask, if any, is answered.",
                "type": "string",
                "minLength": 1
              },
              "asks_scout": {
                "description": "`go`, or the value connection the scout fills.",
                "anyOf": [
                  {
                    "type": "string",
                    "const": "go"
                  },
                  {
                    "type": "string",
                    "pattern": "^[a-z][a-z0-9_]*$",
                    "not": {
                      "enum": [
                        "self",
                        "event"
                      ]
                    },
                    "description": "Lowercase letters, digits and `_`, starting with a letter, and never `self` or `event`."
                  }
                ]
              },
              "asks_user": {
                "description": "Asks you for a go or no-go, in place of the scout.",
                "type": "string",
                "const": "go"
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type"
            ],
            "additionalProperties": false,
            "title": "logic",
            "not": {
              "required": [
                "asks_scout",
                "asks_user"
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "listen",
                "description": "`listen`: reacts when new items arrive on `on`."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "on": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "The connection whose new items it reacts to."
              },
              "pass": {
                "type": "string",
                "minLength": 1,
                "description": "`true` passes."
              },
              "notify": {
                "description": "Tell the scout when it passes.",
                "type": "boolean",
                "const": true
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "on",
              "pass"
            ],
            "additionalProperties": false,
            "title": "listen"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "order",
                "description": "`order`: asks the door to place the mode's order."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "tags": {
                "description": "Labels, found as `.tag`.",
                "type": "array",
                "items": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_-]*$"
                }
              },
              "bound": {
                "anyOf": [
                  {
                    "type": "string",
                    "const": "once"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "max": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 9007199254740991
                      }
                    },
                    "required": [
                      "max"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "ttl": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "ttl"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cooldown": {
                        "type": "string",
                        "pattern": "^[1-9][0-9]*[smhdw]$",
                        "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                      }
                    },
                    "required": [
                      "cooldown"
                    ],
                    "additionalProperties": false
                  }
                ],
                "description": "How often it may pass. Required on a block that can pass more than once."
              },
              "ask": {
                "type": "object",
                "properties": {
                  "deadline": {
                    "type": "string",
                    "pattern": "^[1-9][0-9]*[smhdw]$",
                    "description": "A whole number of at least 1 and `s`, `m`, `h`, `d` or `w`, such as `30s`. The shortest clock room is `1s`."
                  },
                  "catch": {
                    "anyOf": [
                      {
                        "type": "object",
                        "properties": {
                          "retry": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 9007199254740991
                          }
                        },
                        "required": [
                          "retry"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "object",
                        "properties": {
                          "back": {
                            "type": "string",
                            "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                            "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                          }
                        },
                        "required": [
                          "back"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "string",
                        "const": "end_group"
                      },
                      {
                        "type": "string",
                        "const": "up"
                      }
                    ],
                    "description": "What a failed ask does: `{ \"retry\": 3 }`, `{ \"back\": \"<title>\" }` to an earlier block of its line, `\"end_group\"`, or `\"up\"` to fail its group."
                  }
                },
                "required": [
                  "deadline",
                  "catch"
                ],
                "additionalProperties": false,
                "description": "On any block that asks the door or the scout: how long it waits, and what it does when the ask fails."
              },
              "directions": {
                "description": "Prose for the scout, sent when this block notifies or asks.",
                "type": "string"
              },
              "on_pass": {
                "description": "Sets made when it passes, each `[selector, property, value]`.",
                "type": "array",
                "items": {
                  "type": "array",
                  "prefixItems": [
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {
                      "type": "string",
                      "minLength": 1
                    },
                    {}
                  ],
                  "items": false,
                  "minItems": 3,
                  "maxItems": 3,
                  "description": "`[selector, property, value]`."
                }
              },
              "keep": {
                "description": "What to keep in its store when it passes: name → CEL. At most 64 values, each at most 1 MiB of JSON.",
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "pattern": "^[a-z][a-z0-9_]*$"
                },
                "additionalProperties": {
                  "type": "string",
                  "minLength": 1,
                  "description": "A CEL formula."
                },
                "maxProperties": 64
              },
              "no_return": {
                "description": "Once it passes, every block before it is `locked`.",
                "type": "boolean",
                "const": true
              },
              "via": {
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                },
                "description": "A `trade` connection. The order's mode and assets come from it."
              },
              "fields": {
                "description": "The spot order's fields, less `assets`, which come from `via`. Each is a value or `{ cel }`; `type` and `side` are values.",
                "$ref": "#/$defs/spot_fields"
              },
              "expect": {
                "type": "object",
                "propertyNames": {
                  "type": "string",
                  "enum": [
                    "slippage_bps",
                    "fill_seconds",
                    "unfilled_pct",
                    "stop_resting_seconds",
                    "bar_late_seconds"
                  ]
                },
                "additionalProperties": {
                  "type": "object",
                  "properties": {
                    "normal": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most the measure may be and still be met, in the measure's unit."
                    },
                    "limit": {
                      "type": "number",
                      "minimum": 0,
                      "description": "The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`."
                    },
                    "on_miss": {
                      "description": "What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.",
                      "type": "string",
                      "enum": [
                        "note",
                        "issue",
                        "wake"
                      ]
                    },
                    "runs": {
                      "description": "When drifting too often counts as a miss: `{ \"of\": 20, \"drifted\": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.",
                      "type": "object",
                      "properties": {
                        "of": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        },
                        "drifted": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 9007199254740991
                        }
                      },
                      "required": [
                        "of",
                        "drifted"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "required": [
                    "normal",
                    "limit"
                  ],
                  "additionalProperties": false,
                  "title": "A range"
                },
                "description": "The ranges this order is measured against, by measure."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "via",
              "fields"
            ],
            "additionalProperties": false,
            "title": "order"
          }
        ],
        "title": "A block",
        "description": "A leaf of the tree: `logic`, `listen` or `order`."
      },
      "spot_fields": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty"
            ],
            "additionalProperties": false,
            "title": "market, by quantity",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "buy",
                "description": "`buy`. Only a buy spends a set amount."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "quote_qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the quote to spend. A market buy only."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "quote_qty"
            ],
            "additionalProperties": false,
            "title": "market, by what to spend"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "limit",
                "description": "Which order this is: `limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "post_only": {
                "anyOf": [
                  {
                    "type": "boolean"
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "price"
            ],
            "additionalProperties": false,
            "title": "limit",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss",
                "description": "Which order this is: `stop_loss`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "stop_loss"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss_limit",
                "description": "Which order this is: `stop_loss_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "stop_loss_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit",
                "description": "Which order this is: `take_profit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "take_profit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit_limit",
                "description": "Which order this is: `take_profit_limit`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "trigger_price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that wakes a resting order."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "The price that wakes a resting order."
              },
              "price": {
                "anyOf": [
                  {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "A limit price, in the quote."
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "anyOf": [
                  {
                    "type": "string",
                    "enum": [
                      "gtc",
                      "ioc",
                      "fok"
                    ]
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": ""
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "take_profit_limit"
          },
          {
            "type": "object",
            "properties": {
              "side": {
                "type": "string",
                "const": "sell",
                "description": "`sell`. An oco guards what is held."
              },
              "type": {
                "type": "string",
                "const": "oco",
                "description": "Which order this is: `oco`."
              },
              "qty": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^[0-9]+$",
                        "description": "A whole number in a string: the amount in the asset's smallest unit."
                      },
                      "asset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset's full name, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 9007199254740991,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "description": "An amount of one asset."
                  },
                  {
                    "type": "number",
                    "exclusiveMinimum": 0
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "How much of the base."
              },
              "stop_loss": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "anyOf": [
                  {
                    "type": "object",
                    "properties": {
                      "trigger_price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$",
                            "description": "The price that fires it."
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": "The price that fires it."
                      },
                      "price": {
                        "anyOf": [
                          {
                            "type": "string",
                            "pattern": "^[0-9]+(\\.[0-9]+)?$"
                          },
                          {
                            "type": "object",
                            "properties": {
                              "cel": {
                                "type": "string",
                                "minLength": 1,
                                "description": "A CEL formula."
                              }
                            },
                            "required": [
                              "cel"
                            ],
                            "additionalProperties": false,
                            "title": "a formula",
                            "description": "A CEL formula whose answer is the field's value."
                          }
                        ],
                        "description": ""
                      }
                    },
                    "required": [
                      "trigger_price"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "cel": {
                        "type": "string",
                        "minLength": 1,
                        "description": "A CEL formula."
                      }
                    },
                    "required": [
                      "cel"
                    ],
                    "additionalProperties": false,
                    "title": "a formula",
                    "description": "A CEL formula whose answer is the field's value."
                  }
                ],
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "side",
              "type",
              "qty",
              "stop_loss",
              "take_profit"
            ],
            "additionalProperties": false,
            "title": "oco"
          }
        ]
      },
      "group": {
        "anyOf": [
          {
            "$ref": "#/$defs/__schema0"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "if",
                "description": "`if`: its children are branches, read top to bottom; the first whose guard is true runs."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "each": {
                "description": "A room connection: one copy of this group per list of assets on it.",
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                }
              },
              "copied_from": {
                "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
                "type": "object",
                "properties": {
                  "version": {
                    "type": "string",
                    "minLength": 1
                  },
                  "path": {
                    "type": "string"
                  }
                },
                "required": [
                  "version",
                  "path"
                ],
                "additionalProperties": false
              },
              "children": {
                "minItems": 2,
                "type": "array",
                "items": {
                  "type": "object",
                  "properties": {
                    "title": {
                      "type": "string",
                      "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                      "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
                    },
                    "guard": {
                      "description": "A CEL guard. The last branch has none: it is the `else`.",
                      "type": "string",
                      "minLength": 1
                    },
                    "children": {
                      "minItems": 1,
                      "type": "array",
                      "items": {
                        "$ref": "#/$defs/node"
                      }
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1,
                      "description": "The node's stable id, unique in the file."
                    }
                  },
                  "required": [
                    "children"
                  ],
                  "additionalProperties": false
                },
                "description": "Branches, read top to bottom. The last has no guard: it is the `else`."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "children"
            ],
            "additionalProperties": false,
            "title": "if"
          },
          {
            "type": "object",
            "properties": {
              "type": {
                "type": "string",
                "const": "all",
                "description": "`all`: its children listen at the same time."
              },
              "title": {
                "type": "string",
                "pattern": "^[A-Za-z][A-Za-z0-9 -]*$",
                "description": "Yours; optional. Letters, digits, spaces and `-`, starting with a letter. A selector finds it as `#the-title`, lowercased, with `-` for spaces."
              },
              "each": {
                "description": "A room connection: one copy of this group per list of assets on it.",
                "type": "string",
                "pattern": "^[a-z][a-z0-9_]*$",
                "not": {
                  "enum": [
                    "self",
                    "event"
                  ]
                }
              },
              "copied_from": {
                "description": "The template version and JSON Pointer it was copied from. Never read by the runtime.",
                "type": "object",
                "properties": {
                  "version": {
                    "type": "string",
                    "minLength": 1
                  },
                  "path": {
                    "type": "string"
                  }
                },
                "required": [
                  "version",
                  "path"
                ],
                "additionalProperties": false
              },
              "children": {
                "minItems": 1,
                "type": "array",
                "items": {
                  "$ref": "#/$defs/node"
                },
                "description": "Blocks and groups, listening at the same time."
              },
              "id": {
                "type": "string",
                "minLength": 1,
                "description": "The node's stable id, unique in the file."
              }
            },
            "required": [
              "type",
              "children"
            ],
            "additionalProperties": false,
            "title": "all"
          }
        ],
        "title": "A group",
        "description": "A node of the tree: `line`, `if` or `all`."
      }
    }
  },
  "tool.bars.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.bars.input.schema.json",
    "type": "object",
    "properties": {
      "assets": {
        "description": "The list.",
        "$ref": "#/$defs/asset_list"
      },
      "interval": {
        "type": "string",
        "pattern": "^[1-9][0-9]*[smhdw]$",
        "description": "One of the thread's `intervals`."
      },
      "from": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's start. Required."
      },
      "to": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's end. Required."
      }
    },
    "required": [
      "assets",
      "interval",
      "from",
      "to"
    ],
    "additionalProperties": false,
    "title": "bars, input",
    "$defs": {
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.bars.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.bars.output.schema.json",
    "type": "object",
    "properties": {
      "items": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "time": {
              "type": "integer",
              "exclusiveMinimum": 0,
              "maximum": 9007199254740991,
              "description": "When it was true at its source, in epoch ms."
            },
            "visible_at": {
              "description": "When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order.",
              "type": "integer",
              "exclusiveMinimum": 0,
              "maximum": 9007199254740991
            },
            "body": {
              "$ref": "#/$defs/bar"
            }
          },
          "required": [
            "time",
            "body"
          ],
          "additionalProperties": false
        },
        "description": "Items, newest first."
      },
      "next": {
        "description": "The exclusive to of the next page, when more items remain; omitted on the last page.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      },
      "simulated": {
        "description": "`true` when the bars are made up.",
        "type": "boolean"
      }
    },
    "required": [
      "items"
    ],
    "additionalProperties": false,
    "title": "Bars",
    "$defs": {
      "bar": {
        "type": "object",
        "properties": {
          "open": {
            "type": "number",
            "description": "The first price over the interval."
          },
          "high": {
            "type": "number",
            "description": "The highest price."
          },
          "low": {
            "type": "number",
            "description": "The lowest price."
          },
          "close": {
            "type": "number",
            "description": "The last price."
          },
          "volume": {
            "type": "number",
            "description": "The volume traded."
          }
        },
        "required": [
          "open",
          "high",
          "low",
          "close",
          "volume"
        ],
        "additionalProperties": false,
        "title": "A bar",
        "description": "One candle over one interval. Plain numbers."
      }
    }
  },
  "tool.cancel.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.cancel.input.schema.json",
    "type": "object",
    "properties": {
      "action_id": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32,
        "description": "This cancel's own id. Asking again with the same id never cancels twice. 32 characters or fewer."
      },
      "target": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32,
        "description": "The `action_id` of the resting order to cancel."
      }
    },
    "required": [
      "action_id",
      "target"
    ],
    "additionalProperties": false,
    "title": "cancel, input"
  },
  "tool.cancel.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.cancel.output.schema.json",
    "$ref": "#/$defs/report",
    "$defs": {
      "report": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string",
            "description": "The same."
          },
          "state": {
            "type": "string",
            "enum": [
              "filled",
              "cancelled",
              "rejected",
              "resting",
              "not_found"
            ],
            "description": "Where the order is."
          },
          "filled": {
            "description": "The running total.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "price": {
            "description": "The fill's price.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d+)?$"
          },
          "fee": {
            "description": "The fill's fee.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "pnl": {
            "description": "The fill's profit or loss.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "moved": {
            "description": "What it moved.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "at": {
            "description": "When.",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "reason": {
            "description": "Why, in the venue's words, for an order it rejected.",
            "type": "string"
          },
          "side": {
            "description": "The side the venue says it traded. The door checks it against what it sent.",
            "type": "string"
          },
          "assets": {
            "description": "The list the venue says it traded. The door checks it against what it sent.",
            "$ref": "#/$defs/asset_list"
          },
          "basis": {
            "description": "What a simulated fill was priced from, such as the bar or the quote, for the record.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "gap": {
            "description": "A simulated stop that filled past its trigger, because the price gapped over it.",
            "type": "boolean"
          }
        },
        "required": [
          "action_id",
          "state"
        ],
        "additionalProperties": false,
        "title": "A report",
        "description": "What a thread says about an action."
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "tool.depth.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.depth.input.schema.json",
    "type": "object",
    "properties": {
      "assets": {
        "description": "The list.",
        "$ref": "#/$defs/asset_list"
      }
    },
    "required": [
      "assets"
    ],
    "additionalProperties": false,
    "title": "depth, input",
    "$defs": {
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.depth.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.depth.output.schema.json",
    "type": "object",
    "properties": {
      "bids": {
        "type": "array",
        "items": {
          "type": "array",
          "prefixItems": [
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            },
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            }
          ],
          "items": false,
          "minItems": 2,
          "maxItems": 2,
          "description": "`[price, size]`."
        },
        "description": "A list of `[price, size]`, best price first. Decimal strings, as in a quote."
      },
      "asks": {
        "type": "array",
        "items": {
          "type": "array",
          "prefixItems": [
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            },
            {
              "type": "string",
              "pattern": "^\\d+(\\.\\d{1,18})?$",
              "description": "A decimal string."
            }
          ],
          "items": false,
          "minItems": 2,
          "maxItems": 2,
          "description": "`[price, size]`."
        },
        "description": "A list of `[price, size]`, best price first. Decimal strings, as in a quote."
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The time this was true at the venue, in epoch ms."
      },
      "simulated": {
        "description": "Marks made-up data.",
        "type": "boolean"
      }
    },
    "required": [
      "bids",
      "asks",
      "as_of"
    ],
    "additionalProperties": false,
    "title": "The order book"
  },
  "tool.funding.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.funding.input.schema.json",
    "type": "object",
    "properties": {
      "assets": {
        "description": "The list.",
        "$ref": "#/$defs/asset_list"
      },
      "from": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's start."
      },
      "to": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's end."
      }
    },
    "required": [
      "assets",
      "from",
      "to"
    ],
    "additionalProperties": false,
    "title": "funding, input",
    "$defs": {
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.funding.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.funding.output.schema.json",
    "type": "object",
    "properties": {
      "next": {
        "type": "object",
        "properties": {
          "rate": {
            "type": "string",
            "pattern": "^-?\\d+(\\.\\d{1,18})?$"
          },
          "at": {
            "anyOf": [
              {
                "type": "integer",
                "exclusiveMinimum": 0,
                "maximum": 9007199254740991,
                "description": "Epoch ms."
              },
              {
                "type": "null"
              }
            ],
            "description": "`null` where funding accrues all the time."
          },
          "interval_ms": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "Epoch ms."
          }
        },
        "required": [
          "rate",
          "at",
          "interval_ms"
        ],
        "additionalProperties": false,
        "description": "The next rate: `rate`, `at`, `interval_ms`."
      },
      "past": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "rate": {
              "type": "string",
              "pattern": "^-?\\d+(\\.\\d{1,18})?$"
            },
            "at": {
              "type": "integer",
              "exclusiveMinimum": 0,
              "maximum": 9007199254740991,
              "description": "Epoch ms."
            }
          },
          "required": [
            "rate",
            "at"
          ],
          "additionalProperties": false
        },
        "description": "A list of `{ rate, at }`."
      }
    },
    "required": [
      "next",
      "past"
    ],
    "additionalProperties": false,
    "title": "Funding"
  },
  "tool.instruments.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.instruments.input.schema.json",
    "type": "object",
    "properties": {},
    "additionalProperties": false,
    "title": "instruments, input"
  },
  "tool.instruments.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.instruments.output.schema.json",
    "type": "array",
    "items": {
      "$ref": "#/$defs/instrument"
    },
    "title": "Instruments",
    "$defs": {
      "instrument": {
        "type": "object",
        "properties": {
          "assets": {
            "description": "The list.",
            "$ref": "#/$defs/asset_list"
          },
          "display": {
            "type": "string",
            "minLength": 1,
            "description": "Its shown name. Nothing reads it."
          },
          "kind": {
            "type": "string",
            "enum": [
              "spot",
              "perp",
              "future",
              "option",
              "pool",
              "outcome"
            ],
            "description": "What it is."
          },
          "base": {
            "type": "string",
            "description": "The list's first part."
          },
          "quote": {
            "type": "string",
            "description": "The list's second part."
          },
          "settle": {
            "type": "string",
            "description": "What profit and loss are paid in. For spot and a pool, the quote."
          },
          "price_asset": {
            "type": "string",
            "description": "What its prices are in. Usually the quote. A Deribit option is `ETH/USD`, with a strike in dollars and a price in ETH."
          },
          "qty_asset": {
            "type": "string",
            "description": "The asset `qty` counts. For spot and a pool, the base. For a contract, `contract:<assets>`."
          },
          "contract_size": {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "What one unit of `qty` is. On Binance's ETH perpetual, one contract is `\"1\"` ETH; on Deribit's, settled in the coin, `\"1\"` US dollar. For spot, `\"1\"` of the base."
          },
          "contract_asset": {
            "type": "string",
            "description": "The asset `contract_size` is counted in."
          },
          "expiry": {
            "description": "When a future or option expires, or an outcome resolves, in epoch ms.",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "strike": {
            "description": "An option's strike.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$"
          },
          "right": {
            "description": "An option's right.",
            "type": "string",
            "enum": [
              "call",
              "put"
            ]
          },
          "lot_step": {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "The venue's own limit: the smallest step of a quantity."
          },
          "min_qty": {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "The venue's own limit: the smallest quantity."
          },
          "min_notional": {
            "description": "The venue's own limit: the smallest value of an order.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$"
          },
          "tick_size": {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "The venue's own limit: the smallest step of a price."
          },
          "max_leverage": {
            "description": "The venue's own limit: the most leverage.",
            "type": "number"
          }
        },
        "required": [
          "assets",
          "display",
          "kind",
          "base",
          "quote",
          "settle",
          "price_asset",
          "qty_asset",
          "contract_size",
          "contract_asset",
          "lot_step",
          "min_qty",
          "tick_size"
        ],
        "additionalProperties": false,
        "title": "An instrument",
        "if": {
          "properties": {
            "kind": {
              "const": "option"
            }
          },
          "required": [
            "kind"
          ]
        },
        "then": {
          "required": [
            "expiry",
            "strike",
            "right"
          ]
        },
        "else": {
          "not": {
            "required": [
              "strike",
              "right"
            ]
          },
          "if": {
            "properties": {
              "kind": {
                "const": "perp"
              }
            },
            "required": [
              "kind"
            ]
          },
          "then": {
            "not": {
              "required": [
                "expiry"
              ]
            }
          },
          "else": {
            "if": {
              "properties": {
                "kind": {
                  "enum": [
                    "future",
                    "outcome"
                  ]
                }
              },
              "required": [
                "kind"
              ]
            },
            "then": {
              "required": [
                "expiry"
              ]
            }
          }
        }
      },
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.items.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.items.input.schema.json",
    "type": "object",
    "properties": {
      "topic": {
        "type": "string",
        "pattern": "^[a-z0-9-]+$",
        "description": "One of the thread's topics."
      },
      "from": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's start. Required. It applies to `visible_at`."
      },
      "to": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The range's end. Required. It applies to `visible_at`."
      }
    },
    "required": [
      "topic",
      "from",
      "to"
    ],
    "additionalProperties": false,
    "title": "items, input"
  },
  "tool.items.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.items.output.schema.json",
    "type": "object",
    "properties": {
      "items": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "time": {
              "type": "integer",
              "exclusiveMinimum": 0,
              "maximum": 9007199254740991,
              "description": "When it was true at its source, in epoch ms."
            },
            "visible_at": {
              "description": "When the thread could first know it. Left out when it is the same as `time`. A replay hands items over in this order.",
              "type": "integer",
              "exclusiveMinimum": 0,
              "maximum": 9007199254740991
            },
            "body": {
              "description": "The data, fitting the room's schema."
            }
          },
          "required": [
            "time",
            "body"
          ],
          "additionalProperties": false,
          "title": "An item",
          "description": "One entry in a room's list."
        },
        "description": "Items, newest first."
      },
      "next": {
        "description": "The exclusive to of the next page, when more items remain; omitted on the last page.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      },
      "simulated": {
        "description": "Marks made-up data.",
        "type": "boolean"
      }
    },
    "required": [
      "items"
    ],
    "additionalProperties": false,
    "title": "Items"
  },
  "tool.mark.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.mark.input.schema.json",
    "type": "object",
    "properties": {
      "assets": {
        "description": "The list.",
        "$ref": "#/$defs/asset_list"
      },
      "at": {
        "description": "A time, in epoch ms.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      }
    },
    "required": [
      "assets"
    ],
    "additionalProperties": false,
    "title": "mark, input",
    "$defs": {
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.mark.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.mark.output.schema.json",
    "type": "object",
    "properties": {
      "mark": {
        "type": "string",
        "pattern": "^\\d+(\\.\\d{1,18})?$",
        "description": "The mark price, a decimal string."
      },
      "index": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ],
        "description": "The index price. `null` if the venue has none."
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "The time this was true."
      }
    },
    "required": [
      "mark",
      "index",
      "as_of"
    ],
    "additionalProperties": false,
    "title": "A mark"
  },
  "tool.quote.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.quote.input.schema.json",
    "type": "object",
    "properties": {
      "assets": {
        "description": "The list.",
        "$ref": "#/$defs/asset_list"
      },
      "at": {
        "description": "A past time, in epoch ms. Left out, it means now.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      },
      "size": {
        "description": "The quantity to price, for a venue where the price depends on it.",
        "type": "string",
        "pattern": "^\\d+(\\.\\d{1,18})?$"
      }
    },
    "required": [
      "assets"
    ],
    "additionalProperties": false,
    "title": "quote, input",
    "$defs": {
      "__schema0": {
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "$ref": "#/$defs/__schema0"
      }
    }
  },
  "tool.quote.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.quote.output.schema.json",
    "type": "object",
    "properties": {
      "bid": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ],
        "description": "A decimal string. `null` for an empty side."
      },
      "bid_size": {
        "description": "A decimal string. `null` if unknown.",
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ]
      },
      "ask": {
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ],
        "description": "A decimal string. `null` for an empty side."
      },
      "ask_size": {
        "description": "A decimal string. `null` if unknown.",
        "anyOf": [
          {
            "type": "string",
            "pattern": "^\\d+(\\.\\d{1,18})?$",
            "description": "A decimal string."
          },
          {
            "type": "null"
          }
        ]
      },
      "as_of": {
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991,
        "description": "Required. The time this was true at the venue, in epoch ms."
      },
      "size": {
        "description": "Echoed when asked.",
        "type": "string",
        "pattern": "^\\d+(\\.\\d{1,18})?$"
      },
      "closed": {
        "description": "`true` when the market isn't trading.",
        "type": "boolean"
      },
      "simulated": {
        "description": "Marks made-up data.",
        "type": "boolean"
      }
    },
    "required": [
      "bid",
      "ask",
      "as_of"
    ],
    "additionalProperties": false,
    "title": "A quote"
  },
  "tool.statement.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.statement.input.schema.json",
    "type": "object",
    "properties": {
      "after": {
        "description": "The `next` of the last statement.",
        "type": "string"
      }
    },
    "additionalProperties": false,
    "title": "statement, input"
  },
  "tool.statement.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.statement.output.schema.json",
    "$ref": "#/$defs/statement",
    "$defs": {
      "statement": {
        "type": "object",
        "properties": {
          "as_of": {
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991,
            "description": "The moment it is of."
          },
          "next": {
            "description": "Where the next statement starts.",
            "type": "string"
          },
          "balances": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            },
            "description": "What the account holds."
          },
          "positions": {
            "description": "Its positions, if the platform has them.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "assets": {
                  "$ref": "#/$defs/asset_list"
                },
                "side": {
                  "type": "string",
                  "enum": [
                    "long",
                    "short"
                  ]
                },
                "qty": {
                  "type": "object",
                  "properties": {
                    "amount": {
                      "type": "string",
                      "pattern": "^-?\\d+$",
                      "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                    },
                    "asset": {
                      "type": "string",
                      "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                      "description": "The asset, named `type:address`, such as `binance:SOL`."
                    },
                    "decimals": {
                      "type": "integer",
                      "minimum": 0,
                      "maximum": 36,
                      "description": "How many decimal places the asset has."
                    }
                  },
                  "required": [
                    "amount",
                    "asset",
                    "decimals"
                  ],
                  "additionalProperties": false,
                  "title": "An amount"
                }
              },
              "required": [
                "assets",
                "side",
                "qty"
              ],
              "additionalProperties": false
            }
          },
          "open_orders": {
            "description": "Its orders still open.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "client_id": {
                  "type": "string"
                }
              },
              "required": [
                "client_id"
              ],
              "additionalProperties": {}
            }
          },
          "address": {
            "description": "The account's address on its network, when it has one.",
            "type": [
              "string",
              "null"
            ]
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "fees": {
            "description": "The account's fee rates, in basis points (100 is 1%), when the venue says them. A maker order waits in the book; a taker order fills against one already there.",
            "type": "object",
            "properties": {
              "maker_bps": {
                "type": "number"
              },
              "taker_bps": {
                "type": "number"
              },
              "fee_in": {
                "description": "What a fee is taken in: what the trade received, or the quote asset.",
                "type": "string",
                "enum": [
                  "received",
                  "quote"
                ]
              }
            },
            "additionalProperties": false
          },
          "lines": {
            "description": "The venue's own record since `after`: trades, fees, funding, liquidations, transfers.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string"
                },
                "at": {
                  "type": "number"
                },
                "client_id": {
                  "description": "The Agentix action id, sent with every order as the platform's own order id. It matches a line to an action. 32 characters or fewer.",
                  "type": "string"
                },
                "kind": {
                  "type": "string",
                  "description": "The platform's own word, such as `trade`, `funding` or `liquidation`. Agentix keeps no list of kinds."
                },
                "moved": {
                  "type": "array",
                  "items": {
                    "type": "object",
                    "properties": {
                      "amount": {
                        "type": "string",
                        "pattern": "^-?\\d+$",
                        "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                      },
                      "asset": {
                        "type": "string",
                        "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                        "description": "The asset, named `type:address`, such as `binance:SOL`."
                      },
                      "decimals": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 36,
                        "description": "How many decimal places the asset has."
                      }
                    },
                    "required": [
                      "amount",
                      "asset",
                      "decimals"
                    ],
                    "additionalProperties": false,
                    "title": "An amount"
                  },
                  "description": "The amounts the line moved."
                },
                "note": {
                  "type": "string"
                }
              },
              "required": [
                "id",
                "kind",
                "moved"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "as_of",
          "balances"
        ],
        "additionalProperties": false,
        "title": "A statement"
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "tool.status.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.status.input.schema.json",
    "type": "object",
    "properties": {
      "action_id": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32,
        "description": "The action asked about: a trade, a cancel or a transfer."
      }
    },
    "required": [
      "action_id"
    ],
    "additionalProperties": false,
    "title": "status, input"
  },
  "tool.status.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.status.output.schema.json",
    "$ref": "#/$defs/report",
    "$defs": {
      "report": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string",
            "description": "The same."
          },
          "state": {
            "type": "string",
            "enum": [
              "filled",
              "cancelled",
              "rejected",
              "resting",
              "not_found"
            ],
            "description": "Where the order is."
          },
          "filled": {
            "description": "The running total.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "price": {
            "description": "The fill's price.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d+)?$"
          },
          "fee": {
            "description": "The fill's fee.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "pnl": {
            "description": "The fill's profit or loss.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "moved": {
            "description": "What it moved.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "at": {
            "description": "When.",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "reason": {
            "description": "Why, in the venue's words, for an order it rejected.",
            "type": "string"
          },
          "side": {
            "description": "The side the venue says it traded. The door checks it against what it sent.",
            "type": "string"
          },
          "assets": {
            "description": "The list the venue says it traded. The door checks it against what it sent.",
            "$ref": "#/$defs/asset_list"
          },
          "basis": {
            "description": "What a simulated fill was priced from, such as the bar or the quote, for the record.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "gap": {
            "description": "A simulated stop that filled past its trigger, because the price gapped over it.",
            "type": "boolean"
          }
        },
        "required": [
          "action_id",
          "state"
        ],
        "additionalProperties": false,
        "title": "A report",
        "description": "What a thread says about an action."
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "tool.trade.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.trade.input.schema.json",
    "type": "object",
    "properties": {
      "action_id": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32,
        "description": "The idempotency key, and the venue's own order id. 32 characters or fewer."
      },
      "spot": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty"
            ],
            "additionalProperties": false,
            "title": "market, by quantity",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "const": "buy",
                "description": "`buy`. Only a buy spends a set amount."
              },
              "type": {
                "type": "string",
                "const": "market",
                "description": "Which order this is: `market`."
              },
              "quote_qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the quote to spend. A market buy only."
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "quote_qty"
            ],
            "additionalProperties": false,
            "title": "market, by what to spend"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "limit",
                "description": "Which order this is: `limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              },
              "post_only": {
                "description": "Refuse a limit that would fill at once.",
                "type": "boolean"
              },
              "stop_loss": {
                "description": "A stop the venue places when this order fills. Needs a thread that declares `brackets`.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              },
              "take_profit": {
                "description": "A take profit the venue places when this order fills. Needs a thread that declares `brackets`. With both attached, one filling cancels the other.",
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "price"
            ],
            "additionalProperties": false,
            "title": "limit",
            "not": {
              "properties": {
                "side": {
                  "const": "sell"
                }
              },
              "required": [
                "side"
              ],
              "anyOf": [
                {
                  "required": [
                    "stop_loss"
                  ]
                },
                {
                  "required": [
                    "take_profit"
                  ]
                }
              ]
            }
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss",
                "description": "Which order this is: `stop_loss`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "stop_loss"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "stop_loss_limit",
                "description": "Which order this is: `stop_loss_limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "stop_loss_limit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit",
                "description": "Which order this is: `take_profit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price"
            ],
            "additionalProperties": false,
            "title": "take_profit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "enum": [
                  "buy",
                  "sell"
                ],
                "description": "`buy` or `sell`. A sell is only of what is held."
              },
              "type": {
                "type": "string",
                "const": "take_profit_limit",
                "description": "Which order this is: `take_profit_limit`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "trigger_price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "The price that wakes a resting order."
              },
              "price": {
                "type": "string",
                "pattern": "^[0-9]+(\\.[0-9]+)?$",
                "description": "A limit price, in the quote."
              },
              "time_in_force": {
                "description": "How long a limit rests. Left out, it is `gtc`.",
                "type": "string",
                "enum": [
                  "gtc",
                  "ioc",
                  "fok"
                ]
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "trigger_price",
              "price"
            ],
            "additionalProperties": false,
            "title": "take_profit_limit"
          },
          {
            "type": "object",
            "properties": {
              "assets": {
                "minItems": 2,
                "maxItems": 2,
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                },
                "description": "`[base, quote]`, each by its full name, such as `binance:SOL`."
              },
              "side": {
                "type": "string",
                "const": "sell",
                "description": "`sell`. An oco guards what is held."
              },
              "type": {
                "type": "string",
                "const": "oco",
                "description": "Which order this is: `oco`."
              },
              "qty": {
                "type": "object",
                "properties": {
                  "amount": {
                    "type": "string",
                    "pattern": "^[0-9]+$",
                    "description": "A whole number in a string: the amount in the asset's smallest unit."
                  },
                  "asset": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The asset's full name, such as `binance:SOL`."
                  },
                  "decimals": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 9007199254740991,
                    "description": "How many decimal places the asset has."
                  }
                },
                "required": [
                  "amount",
                  "asset",
                  "decimals"
                ],
                "additionalProperties": false,
                "description": "How much of the base."
              },
              "stop_loss": {
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false,
                "description": "An order the venue places when this one fills, for the quantity that filled."
              },
              "take_profit": {
                "type": "object",
                "properties": {
                  "trigger_price": {
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$",
                    "description": "The price that fires it."
                  },
                  "price": {
                    "description": "Given, it fires as a limit at this price. Left out, it fires at market.",
                    "type": "string",
                    "pattern": "^[0-9]+(\\.[0-9]+)?$"
                  }
                },
                "required": [
                  "trigger_price"
                ],
                "additionalProperties": false,
                "description": "An order the venue places when this one fills, for the quantity that filled."
              }
            },
            "required": [
              "assets",
              "side",
              "type",
              "qty",
              "stop_loss",
              "take_profit"
            ],
            "additionalProperties": false,
            "title": "oco"
          }
        ],
        "description": "The mode's own order, under the mode's name: for `spot`, the spot order."
      }
    },
    "required": [
      "action_id",
      "spot"
    ],
    "additionalProperties": false,
    "title": "trade, input"
  },
  "tool.trade.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.trade.output.schema.json",
    "$ref": "#/$defs/report",
    "$defs": {
      "report": {
        "type": "object",
        "properties": {
          "action_id": {
            "type": "string",
            "description": "The same."
          },
          "state": {
            "type": "string",
            "enum": [
              "filled",
              "cancelled",
              "rejected",
              "resting",
              "not_found"
            ],
            "description": "Where the order is."
          },
          "filled": {
            "description": "The running total.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "price": {
            "description": "The fill's price.",
            "type": "string",
            "pattern": "^\\d+(\\.\\d+)?$"
          },
          "fee": {
            "description": "The fill's fee.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "pnl": {
            "description": "The fill's profit or loss.",
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          "moved": {
            "description": "What it moved.",
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "amount": {
                  "type": "string",
                  "pattern": "^-?\\d+$",
                  "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
                },
                "asset": {
                  "type": "string",
                  "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                  "description": "The asset, named `type:address`, such as `binance:SOL`."
                },
                "decimals": {
                  "type": "integer",
                  "minimum": 0,
                  "maximum": 36,
                  "description": "How many decimal places the asset has."
                }
              },
              "required": [
                "amount",
                "asset",
                "decimals"
              ],
              "additionalProperties": false,
              "title": "An amount"
            }
          },
          "simulated": {
            "description": "Whether it is made up.",
            "type": "boolean"
          },
          "at": {
            "description": "When.",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 9007199254740991
          },
          "reason": {
            "description": "Why, in the venue's words, for an order it rejected.",
            "type": "string"
          },
          "side": {
            "description": "The side the venue says it traded. The door checks it against what it sent.",
            "type": "string"
          },
          "assets": {
            "description": "The list the venue says it traded. The door checks it against what it sent.",
            "$ref": "#/$defs/asset_list"
          },
          "basis": {
            "description": "What a simulated fill was priced from, such as the bar or the quote, for the record.",
            "type": "object",
            "propertyNames": {
              "type": "string"
            },
            "additionalProperties": {}
          },
          "gap": {
            "description": "A simulated stop that filled past its trigger, because the price gapped over it.",
            "type": "boolean"
          }
        },
        "required": [
          "action_id",
          "state"
        ],
        "additionalProperties": false,
        "title": "A report",
        "description": "What a thread says about an action."
      },
      "asset_list": {
        "title": "A list of assets",
        "description": "Each place an asset's full name, or a list of them, as the mode's shape says.",
        "readOnly": true,
        "type": "array",
        "items": {
          "anyOf": [
            {
              "type": "string"
            },
            {
              "$ref": "#/$defs/asset_list"
            }
          ]
        }
      }
    }
  },
  "tool.transfer.input": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.transfer.input.schema.json",
    "type": "object",
    "properties": {
      "action_id": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32,
        "description": "Its id. Asking again with the same id never acts twice. 32 characters or fewer."
      },
      "amount": {
        "type": "object",
        "properties": {
          "amount": {
            "type": "string",
            "pattern": "^-?\\d+$",
            "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
          },
          "asset": {
            "type": "string",
            "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
            "description": "The asset, named `type:address`, such as `binance:SOL`."
          },
          "decimals": {
            "type": "integer",
            "minimum": 0,
            "maximum": 36,
            "description": "How many decimal places the asset has."
          }
        },
        "required": [
          "amount",
          "asset",
          "decimals"
        ],
        "additionalProperties": false,
        "title": "An amount",
        "description": "What to move, with `amount` a whole number in a string. The asset is one the thread declared under `transfer.assets`."
      },
      "to": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string",
            "minLength": 1
          },
          "address": {
            "type": "string",
            "minLength": 1
          }
        },
        "required": [
          "name",
          "address"
        ],
        "additionalProperties": false,
        "description": "A destination the user has allowed, by its name, with the address the door looked up. Whoever asks the door gives only the name."
      }
    },
    "required": [
      "action_id",
      "amount",
      "to"
    ],
    "additionalProperties": false,
    "title": "transfer, input"
  },
  "tool.transfer.output": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "tool.transfer.output.schema.json",
    "type": "object",
    "properties": {
      "action_id": {
        "type": "string",
        "description": "The same."
      },
      "state": {
        "type": "string",
        "enum": [
          "done",
          "pending",
          "rejected",
          "not_found"
        ],
        "description": "`pending` while the venue or chain is still working."
      },
      "moved": {
        "description": "What left the account.",
        "type": "object",
        "properties": {
          "amount": {
            "type": "string",
            "pattern": "^-?\\d+$",
            "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
          },
          "asset": {
            "type": "string",
            "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
            "description": "The asset, named `type:address`, such as `binance:SOL`."
          },
          "decimals": {
            "type": "integer",
            "minimum": 0,
            "maximum": 36,
            "description": "How many decimal places the asset has."
          }
        },
        "required": [
          "amount",
          "asset",
          "decimals"
        ],
        "additionalProperties": false,
        "title": "An amount"
      },
      "fee": {
        "description": "What the venue or network charged, or `null`.",
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "amount": {
                "type": "string",
                "pattern": "^-?\\d+$",
                "description": "A whole number in a string, in the asset's smallest unit. Negative for money that left."
              },
              "asset": {
                "type": "string",
                "pattern": "^[a-z0-9_]+:[^\\s:]+(:[^\\s:]+)*$",
                "description": "The asset, named `type:address`, such as `binance:SOL`."
              },
              "decimals": {
                "type": "integer",
                "minimum": 0,
                "maximum": 36,
                "description": "How many decimal places the asset has."
              }
            },
            "required": [
              "amount",
              "asset",
              "decimals"
            ],
            "additionalProperties": false,
            "title": "An amount"
          },
          {
            "type": "null"
          }
        ]
      },
      "reference": {
        "description": "The venue's own id, or the transaction's hash.",
        "type": "string"
      },
      "simulated": {
        "description": "Whether it is made up.",
        "type": "boolean"
      },
      "at": {
        "description": "When.",
        "type": "integer",
        "exclusiveMinimum": 0,
        "maximum": 9007199254740991
      }
    },
    "required": [
      "action_id",
      "state"
    ],
    "additionalProperties": false,
    "title": "A transfer report"
  }
};
