"""Check every session in cases.json against UCP's own booking schema.

UCP's schemas are not copied here. Get them, then run:

    git clone https://github.com/Universal-Commerce-Protocol/ucp
    pip install jsonschema
    python3 examples/ucp-lodging/check_ucp_format.py ucp/source/schemas
"""

import json
import pathlib
import sys

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

here = pathlib.Path(__file__).parent
load = lambda path: json.loads(path.read_text(encoding="utf-8"))

registry = Registry()
for path in pathlib.Path(sys.argv[1]).rglob("*.json"):
    schema = load(path)
    if "$id" in schema:
        registry = registry.with_resource(schema["$id"], Resource.from_contents(schema))

extension = load(here / "offer-in-booking.schema.json")
registry = registry.with_resource(extension["$id"], Resource.from_contents(extension))
composed = {"$ref": extension["$id"] + "#/$defs/dev.ucp.lodging.booking"}
validator = Draft202012Validator(composed, registry=registry)

failed = 0
for case in load(here / "cases.json")["cases"]:
    errors = [error.message for error in validator.iter_errors(case["session"])]
    failed += bool(errors)
    print("FAIL" if errors else "ok  ", case["name"], *errors)

# A check that cannot fail shows nothing: a session without totals must be refused.
broken = {k: v for k, v in case["session"].items() if k != "totals"}
if not list(validator.iter_errors(broken)):
    failed += 1
    print("FAIL a session without totals was accepted")

sys.exit(1 if failed else 0)
