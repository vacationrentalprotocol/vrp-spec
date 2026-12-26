// JSON Schema validation for the keywords the VRP schemas use (draft 2020-12).
//
// One validator for this repository. `scripts/validate-artifacts.mjs` and
// `scripts/verify-stayintent.mjs` both read the schemas through it, so a
// schema means the same thing wherever it is applied.
//
// A keyword this file does not apply is refused, never skipped:
// `unsupportedKeywords(schema)` lists every keyword outside the two sets
// below, every applied keyword whose value has the wrong form (a `maximum`
// that is not a number, a `$ref` that does not resolve inside the document),
// and `validateWithSchema` throws on a schema that has one. A schema can
// therefore not carry a rule that is silently left unchecked.
//
// `format` is an annotation, as it is by default in draft 2020-12
// (JSON Schema Validation §7.2.1): it is accepted and not asserted. `pattern`
// is read as a Unicode regular expression (JSON Schema Core §6.4). Only
// `$ref`s into the same document are resolved (`#` and `#/…`).

/** Keywords this validator applies. */
export const APPLIED_KEYWORDS = Object.freeze([
  "$ref", "$defs", "definitions",
  "type", "const", "enum",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "pattern",
  "required", "properties", "additionalProperties", "propertyNames",
  "items", "contains", "minItems", "maxItems", "uniqueItems",
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
]);

/**
 * Keywords that say something about a schema and constrain nothing.
 * `comment` is not a JSON Schema keyword; schemas/attestations-v0.1.schema.json
 * uses it for a note, and an unknown keyword is an annotation in draft 2020-12.
 */
export const ANNOTATION_KEYWORDS = Object.freeze([
  "$schema", "$id", "$comment", "comment", "title", "description",
  "default", "examples", "format", "deprecated", "readOnly", "writeOnly",
]);

const SCHEMA_VALUED = ["not", "if", "then", "else", "items", "contains", "propertyNames", "additionalProperties"];
const SCHEMA_LIST = ["allOf", "anyOf", "oneOf"];
const SCHEMA_MAP = ["properties", "$defs", "definitions"];

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const TYPE_NAMES = ["array", "boolean", "integer", "null", "number", "object", "string"];
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const compiles = (pattern) => {
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
};
// The form each applied keyword's value has to have for the keyword to be applied as written.
const VALUE_FORM = {
  type: [(value) => [value].flat().length > 0 && [value].flat().every((name) => TYPE_NAMES.includes(name)), "not a type name or a list of them"],
  enum: [Array.isArray, "not a list"],
  minimum: [isFiniteNumber, "not a number"],
  maximum: [isFiniteNumber, "not a number"],
  exclusiveMinimum: [isFiniteNumber, "not a number"],
  exclusiveMaximum: [isFiniteNumber, "not a number"],
  minLength: [isCount, "not a count"],
  maxLength: [isCount, "not a count"],
  minItems: [isCount, "not a count"],
  maxItems: [isCount, "not a count"],
  uniqueItems: [(value) => typeof value === "boolean", "not true or false"],
  pattern: [(value) => typeof value === "string" && compiles(value), "not a regular expression"],
  required: [(value) => Array.isArray(value) && value.every((name) => typeof name === "string"), "not a list of names"],
};

/**
 * Every place in `schema` that carries a keyword this validator does not
 * apply, or an applied keyword in a form it cannot apply as written, as JSON
 * pointers. `root` is the document local `$ref`s resolve against.
 */
export function unsupportedKeywords(schema, at = "#", found = [], root = schema) {
  if (typeof schema === "boolean") return found;
  if (!isPlainObject(schema)) {
    found.push(`${at} (not a schema)`);
    return found;
  }
  for (const [keyword, value] of Object.entries(schema)) {
    if (!APPLIED_KEYWORDS.includes(keyword) && !ANNOTATION_KEYWORDS.includes(keyword)) {
      found.push(`${at}/${keyword}`);
    } else if (keyword === "$ref") {
      let resolves = false;
      try {
        resolves = typeof value === "string" && resolvePointer(root, value) !== undefined;
      } catch {
        resolves = false;
      }
      if (!resolves) found.push(`${at}/$ref (does not resolve inside the document)`);
    } else if (own(VALUE_FORM, keyword)) {
      const [holds, what] = VALUE_FORM[keyword];
      if (!holds(value)) found.push(`${at}/${keyword} (${what})`);
    } else if (SCHEMA_VALUED.includes(keyword)) {
      unsupportedKeywords(value, `${at}/${keyword}`, found, root);
    } else if (SCHEMA_LIST.includes(keyword)) {
      if (!Array.isArray(value)) found.push(`${at}/${keyword} (not a list of schemas)`);
      else value.forEach((candidate, index) => unsupportedKeywords(candidate, `${at}/${keyword}/${index}`, found, root));
    } else if (SCHEMA_MAP.includes(keyword)) {
      if (!isPlainObject(value)) found.push(`${at}/${keyword} (not a map of schemas)`);
      else for (const [name, candidate] of Object.entries(value)) unsupportedKeywords(candidate, `${at}/${keyword}/${name}`, found, root);
    }
  }
  return found;
}

/** JSON equality: member order in an object does not matter, order in an array does. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => own(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

export function dataType(value) {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  if (Number.isInteger(value)) return "integer";
  if (typeof value === "number") return "number";
  return typeof value;
}

export function resolvePointer(document, ref) {
  if (ref === "#") return document;
  if (!ref.startsWith("#/")) throw new Error(`Only local JSON Schema refs are supported: ${ref}`);
  return ref
    .slice(2)
    .split("/")
    .reduce((cursor, part) => cursor?.[part.replace(/~1/g, "/").replace(/~0/g, "~")], document);
}

/**
 * The reasons `value` does not meet `schema`, as a list of strings; empty when
 * it does. `state.rootSchema` is the document local `$ref`s resolve against.
 */
export function validate(schema, value, state, at = "$") {
  const errors = [];
  const add = (message) => errors.push(`${at}: ${message}`);
  // One at a time: a spread of a very long list would exhaust the call stack.
  const addAll = (more) => {
    for (const error of more) errors.push(error);
  };

  if (schema === true) return errors;
  if (schema === false) {
    add("no value is allowed here");
    return errors;
  }

  if (own(schema, "$ref")) {
    const target = resolvePointer(state.rootSchema, schema.$ref);
    if (target === undefined) throw new Error(`JSON Schema ref does not resolve: ${schema.$ref}`);
    addAll(validate(target, value, state, at));
  }

  if (schema.oneOf) {
    const matches = schema.oneOf
      .map((candidate) => validate(candidate, value, state, at))
      .filter((candidateErrors) => candidateErrors.length === 0);
    if (matches.length !== 1) add(`must match exactly one schema in oneOf (matched ${matches.length})`);
  }

  if (schema.anyOf) {
    const matches = schema.anyOf
      .map((candidate) => validate(candidate, value, state, at))
      .filter((candidateErrors) => candidateErrors.length === 0);
    if (matches.length === 0) add("must match at least one schema in anyOf");
  }

  if (schema.allOf) {
    for (const [index, candidate] of schema.allOf.entries()) {
      addAll(validate(candidate, value, state, `${at}.allOf[${index}]`));
    }
  }

  if (own(schema, "not")) {
    const candidateErrors = validate(schema.not, value, state, at);
    if (candidateErrors.length === 0) add("must not match forbidden schema");
  }

  if (own(schema, "if")) {
    const conditionErrors = validate(schema.if, value, state, at);
    if (conditionErrors.length === 0 && own(schema, "then")) {
      addAll(validate(schema.then, value, state, at));
    }
    if (conditionErrors.length > 0 && own(schema, "else")) {
      addAll(validate(schema.else, value, state, at));
    }
  }

  if (schema.type) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = dataType(value);
    const ok = allowed.some((expected) => expected === actual || (expected === "number" && actual === "integer"));
    if (!ok) add(`expected type ${allowed.join("|")}, got ${actual}`);
  }

  if (own(schema, "const") && !deepEqual(value, schema.const)) {
    add(`expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }

  if (schema.enum && !schema.enum.some((candidate) => deepEqual(candidate, value))) {
    add(`expected one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`);
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      add(`expected minimum ${schema.minimum}, got ${value}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      add(`expected maximum ${schema.maximum}, got ${value}`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      add(`expected more than ${schema.exclusiveMinimum}, got ${value}`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      add(`expected less than ${schema.exclusiveMaximum}, got ${value}`);
    }
  }

  if (typeof value === "string") {
    // JSON Schema counts characters, not UTF-16 code units.
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      add(`expected minLength ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      add(`expected maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      add(`does not match pattern ${schema.pattern}`);
    }
  }

  if (isPlainObject(value)) {
    if (schema.required) {
      for (const key of schema.required) {
        if (!own(value, key)) add(`missing required property ${key}`);
      }
    }

    const definedProperties = schema.properties || {};
    for (const [key, propertySchema] of Object.entries(definedProperties)) {
      if (own(value, key)) {
        addAll(validate(propertySchema, value[key], state, `${at}.${key}`));
      }
    }

    if (own(schema, "additionalProperties") && schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (own(definedProperties, key)) continue;
        if (schema.additionalProperties === false) add(`unexpected additional property ${key}`);
        else addAll(validate(schema.additionalProperties, value[key], state, `${at}.${key}`));
      }
    }

    if (own(schema, "propertyNames")) {
      for (const key of Object.keys(value)) {
        const nameErrors = validate(schema.propertyNames, key, state, `${at}.${key}`);
        if (nameErrors.length > 0) add(`property name ${key} is not allowed`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      add(`expected at least ${schema.minItems} item(s), got ${value.length}`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      add(`expected at most ${schema.maxItems} item(s), got ${value.length}`);
    }
    if (schema.uniqueItems === true) {
      const repeated = value.some((item, index) => value.slice(0, index).some((earlier) => deepEqual(earlier, item)));
      if (repeated) add("items are not unique");
    }
    if (own(schema, "contains")) {
      const containsMatch = value.some((item, index) => validate(schema.contains, item, state, `${at}[${index}]`).length === 0);
      if (!containsMatch) add("array does not contain a required matching item");
    }
    if (own(schema, "items")) {
      for (const [index, item] of value.entries()) {
        addAll(validate(schema.items, item, state, `${at}[${index}]`));
      }
    }
  }

  return errors;
}

/**
 * `validate` for a whole schema document, refusing a schema that carries a
 * keyword this validator does not know.
 */
export function validateWithSchema(schema, value) {
  const unknown = unsupportedKeywords(schema);
  if (unknown.length > 0) {
    throw new Error(`JSON Schema keyword(s) this validator does not apply: ${unknown.join(", ")}`);
  }
  return validate(schema, value, { rootSchema: schema });
}
