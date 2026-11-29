// The part of pydantic (v2, lax mode) that juena-rag's models use, so the TypeScript models accept,
// convert and refuse exactly what juena-rag does, with the same error types, locations and messages.
// Checked against fixtures generated from juena-rag (../../fixtures/models.json and boundary.json).
//
// Supported: str (with min_length), int, float, bool (with pydantic's lax conversions), Literal,
// Optional, list[...], fixed tuples, nested models, `extra="forbid"`, `gt` bounds, defaults, and
// "after" model validators that raise ValueError (reported as type "value_error" at loc []).

export type Loc = (string | number)[];

export interface ErrorDetail {
  loc: Loc;
  type: string;
  msg: string;
}

/** pydantic's ValidationError: one or more errors for one model. */
export class ValidationError extends Error {
  readonly errors: ErrorDetail[];
  readonly title: string;
  constructor(title: string, errors: ErrorDetail[]) {
    super(`${errors.length} validation error${errors.length === 1 ? "" : "s"} for ${title}\n${errors.map((e) => `${e.loc.join(".")}\n  ${e.msg} [type=${e.type}]`).join("\n")}`);
    this.name = "ValidationError";
    this.errors = errors;
    this.title = title;
  }
}

/** What a juena-rag validator raises (Python's ValueError); pydantic reports it as "Value error, …". */
export class ModelValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValueError";
  }
}

const INVALID: unique symbol = Symbol("invalid");
type Result<T> = T | typeof INVALID;
export type Parser<T> = (input: unknown, loc: Loc, errors: ErrorDetail[]) => Result<T>;

const fail = (errors: ErrorDetail[], loc: Loc, type: string, msg: string): typeof INVALID => {
  errors.push({ loc, type, msg });
  return INVALID;
};

/** Python's repr() of a str, as juena-rag's messages show values ('paper', "it's"). */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  if (typeof value !== "string") return String(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const escaped = value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  return quote + (quote === "'" ? escaped.replace(/'/g, "\\'") : escaped) + quote;
}

// Python's str.isspace(): JavaScript's \s differs (it has U+FEFF; Python has U+001C–U+001F, U+0085).
const PY_WHITESPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
  0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

/** `not text.strip()` in Python. */
export function pyIsBlank(text: string): boolean {
  for (const ch of text) if (!PY_WHITESPACE.has(ch.codePointAt(0)!)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------- scalars

export const str = (minLength = 0): Parser<string> => (input, loc, errors) => {
  if (typeof input !== "string") return fail(errors, loc, "string_type", "Input should be a valid string");
  if ([...input].length < minLength) {
    return fail(errors, loc, "string_too_short", `String should have at least ${minLength} character${minLength === 1 ? "" : "s"}`);
  }
  return input;
};

export const int = (gt?: number): Parser<number> => (input, loc, errors) => {
  let value: number;
  if (typeof input === "boolean") value = input ? 1 : 0;
  else if (typeof input === "number") {
    if (!Number.isFinite(input)) return fail(errors, loc, "finite_number", "Input should be a finite number");
    if (!Number.isInteger(input)) return fail(errors, loc, "int_from_float", "Input should be a valid integer, got a number with a fractional part");
    value = input;
  } else if (typeof input === "string") {
    const s = input.trim();
    if (!/^[+-]?\d+$/.test(s)) return fail(errors, loc, "int_parsing", "Input should be a valid integer, unable to parse string as an integer");
    value = Number(s);
  } else return fail(errors, loc, "int_type", "Input should be a valid integer");
  if (gt !== undefined && !(value > gt)) return fail(errors, loc, "greater_than", `Input should be greater than ${gt}`);
  return value;
};

export const float: Parser<number> = (input, loc, errors) => {
  if (typeof input === "boolean") return input ? 1 : 0;
  if (typeof input === "number") return input;
  if (typeof input === "string") {
    const s = input.trim();
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return Number(s);
    if (/^[+-]?(inf|infinity)$/i.test(s)) return s.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/i.test(s)) return NaN;
    return fail(errors, loc, "float_parsing", "Input should be a valid number, unable to parse string as a number");
  }
  return fail(errors, loc, "float_type", "Input should be a valid number");
};

const TRUE = new Set(["1", "on", "t", "true", "y", "yes"]);
const FALSE = new Set(["0", "f", "false", "n", "no", "off"]);
export const bool: Parser<boolean> = (input, loc, errors) => {
  if (typeof input === "boolean") return input;
  if (typeof input === "number") {
    if (input === 1) return true;
    if (input === 0) return false;
    return fail(errors, loc, "bool_parsing", "Input should be a valid boolean, unable to interpret input");
  }
  if (typeof input === "string") {
    const s = input.trim().toLowerCase();
    if (TRUE.has(s)) return true;
    if (FALSE.has(s)) return false;
    return fail(errors, loc, "bool_parsing", "Input should be a valid boolean, unable to interpret input");
  }
  return fail(errors, loc, "bool_type", "Input should be a valid boolean");
};

/** Literal["a", "b"]: "Input should be 'a' or 'b'". */
export const literal = <T extends string>(...values: readonly T[]): Parser<T> => (input, loc, errors) => {
  if (values.includes(input as T)) return input as T;
  const reprs = values.map(pyRepr);
  const expected = reprs.length === 1 ? reprs[0] : `${reprs.slice(0, -1).join(", ")} or ${reprs.at(-1)}`;
  return fail(errors, loc, "literal_error", `Input should be ${expected}`);
};

export const optional = <T>(parse: Parser<T>): Parser<T | null> => (input, loc, errors) =>
  input === null || input === undefined ? null : parse(input, loc, errors);

export const list = <T>(item: Parser<T>): Parser<T[]> => (input, loc, errors) => {
  if (!Array.isArray(input)) return fail(errors, loc, "list_type", "Input should be a valid list");
  const before = errors.length;
  const out = input.map((value, i) => item(value, [...loc, i], errors));
  return errors.length > before ? INVALID : (out as T[]);
};

/** A fixed-length tuple, e.g. tuple[float, float, float, float]. */
export const tuple = <T>(...items: Parser<T>[]): Parser<T[]> => (input, loc, errors) => {
  if (!Array.isArray(input)) return fail(errors, loc, "tuple_type", "Input should be a valid tuple");
  const before = errors.length;
  const out = items.map((parse, i) => (i < input.length ? parse(input[i], [...loc, i], errors) : fail(errors, [...loc, i], "missing", "Field required")));
  if (input.length > items.length) {
    fail(errors, loc, "too_long", `Tuple should have at most ${items.length} items after validation, not ${input.length}`);
  }
  return errors.length > before ? INVALID : (out as T[]);
};

// ---------------------------------------------------------------------------------------- models

export interface FieldSpec {
  parse: Parser<unknown>;
  /** Absent: the field is required. */
  default?: () => unknown;
}

export interface ModelDef<T = Record<string, unknown>> {
  name: string;
  /** The class it inherits from (for isinstance), if any. */
  parent?: ModelDef;
  /** In definition order, the parent's first: this is pydantic's validation (and error) order. */
  fields: Record<string, FieldSpec>;
  /** "forbid" (the default here) or "ignore". */
  extra?: "forbid" | "ignore";
  /** mode="before" model validator: may rewrite the input; may raise ValidationError or ModelValueError. */
  before?: (input: unknown) => unknown;
  /** mode="after" model validators, in order; each may raise ModelValueError. */
  after?: ((value: T) => void)[];
}

/** Marks a validated object with its model, so `isInstance` works like Python's isinstance. */
const MODEL = Symbol.for("juena-rag.model");

export function isInstance(value: unknown, def: ModelDef): boolean {
  let current: ModelDef | undefined = (value as { [MODEL]?: ModelDef } | null)?.[MODEL];
  while (current) {
    if (current === def) return true;
    current = current.parent;
  }
  return false;
}

export function modelOf(value: unknown): ModelDef | undefined {
  return (value as { [MODEL]?: ModelDef } | null)?.[MODEL];
}

function stamp<T extends object>(value: T, def: ModelDef): T {
  Object.defineProperty(value, MODEL, { value: def, enumerable: false });
  return value;
}

function valueError(error: ModelValueError): ErrorDetail {
  return { loc: [], type: "value_error", msg: `Value error, ${error.message}` };
}

/** Validate `input` as a `def` model: the validated object, or a ValidationError thrown. */
export function validate<T>(def: ModelDef<T>, input: unknown): T {
  if (def.before) {
    try {
      input = def.before(input);
    } catch (error) {
      if (error instanceof ValidationError) throw new ValidationError(def.name, error.errors);
      if (error instanceof ModelValueError) throw new ValidationError(def.name, [valueError(error)]);
      throw error;
    }
  }
  // An instance of this model (or a subclass) passes as it is, as in pydantic.
  if (isInstance(input, def as ModelDef)) return input as T;
  const errors: ErrorDetail[] = [];
  const out = parseFields(def as ModelDef, input, [], errors);
  if (out === INVALID) throw new ValidationError(def.name, errors);
  for (const check of def.after ?? []) {
    try {
      check(out as T);
    } catch (error) {
      if (error instanceof ModelValueError) throw new ValidationError(def.name, [valueError(error)]);
      throw error;
    }
  }
  return out as T;
}

function parseFields(def: ModelDef, input: unknown, loc: Loc, errors: ErrorDetail[]): Result<Record<string, unknown>> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return fail(errors, loc, "model_type", `Input should be a valid dictionary or instance of ${def.name}`);
  }
  const data = input as Record<string, unknown>;
  const before = errors.length;
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(def.fields)) {
    if (!(name in data) || data[name] === undefined) {
      if (spec.default) out[name] = spec.default();
      else fail(errors, [...loc, name], "missing", "Field required");
      continue;
    }
    const value = spec.parse(data[name], [...loc, name], errors);
    if (value !== INVALID) out[name] = value;
  }
  if ((def.extra ?? "forbid") === "forbid") {
    for (const name of Object.keys(data)) {
      if (!(name in def.fields)) fail(errors, [...loc, name], "extra_forbidden", "Extra inputs are not permitted");
    }
  }
  return errors.length > before ? INVALID : stamp(out, def);
}

/** A nested model as a field type; its "after" validators run as part of the field. */
export const model = <T>(def: ModelDef<T>): Parser<T> => (input, loc, errors) => {
  if (isInstance(input, def as ModelDef)) return input as T;
  const before = errors.length;
  const out = parseFields(def as ModelDef, input, loc, errors);
  if (out === INVALID) return INVALID;
  for (const check of def.after ?? []) {
    try {
      check(out as T);
    } catch (error) {
      if (error instanceof ModelValueError) {
        errors.push({ ...valueError(error), loc });
        return INVALID;
      }
      throw error;
    }
  }
  return errors.length > before ? INVALID : (out as T);
};

/** model_dump(mode="json"): every field, nested models dumped, as plain JSON values. */
export function dump(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dump);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, dump(v)]));
  }
  return value;
}
