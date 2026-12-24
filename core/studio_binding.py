"""One model binding for every Studio operation, resolved on the server the same way (2.4.0 audit gaps, host feature
`studio_binding`, off).

A binding is {endpoint_id, model_id?, effort?}: the model connection, a model within it, and a thinking level that model
publishes. Style drafts, Ask, and Look and fix (its estimate and its start) all read it through `normalize` and check it
through `resolve`, so a pick means the same thing everywhere and is never quietly swapped for another.

- `normalize` accepts the binding as an object, or as the flat `endpoint_id`, `model_id`, `effort` of the older callers
  (an `endpoint_id`-only caller keeps working). The older draft spelling `model` is read as `model_id`. Two spellings of
  one field that disagree, an unknown field and a malformed value are refused (ValueError naming the field).
- `resolve` finds the connection of the current account (LookupError for an id that is not one of theirs), checks the
  model and the effort against what the connection publishes, and returns the connection and the canonical binding.
- An estimate carries an `estimate_id` (`estimate_id`): a digest of the operation, the project and its revision, the
  binding as resolved and the price terms. A start that names an estimate whose id no longer matches (the binding, the
  inputs or the price terms changed) is stale (`check_estimate` raises Stale; the route answers 409 stale_estimate /
  refresh_estimate). A start that names none is not checked, so an older caller keeps working.
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Optional

FEATURE = "studio_binding"
FIELDS = ("endpoint_id", "model_id", "model", "effort")
_MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,119}")
_EFFORT = re.compile(r"[a-z]{2,16}")
_ESTIMATE = re.compile(r"est_[0-9a-f]{24}")


class Stale(ValueError):
    """An estimate that no longer matches what a start would do."""

    def __init__(self, message="The estimate is out of date: the model, the video or the price changed. Refresh it, then start."):
        super().__init__(message)
        self.state, self.action = "stale_estimate", "refresh_estimate"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _same(name: str, first, second):
    if first is not None and second is not None and first != second:
        raise ValueError(f"binding: {name} is given twice with different values. Send it once.")
    return first if first is not None else second


def normalize(binding=None, *, endpoint_id=None, model_id=None, effort=None, model=None) -> Optional[dict]:
    """The canonical {endpoint_id, model_id, effort} (a key only when chosen) or None when nothing was chosen."""
    if binding is not None and not isinstance(binding, dict):
        raise ValueError("binding: an object with endpoint_id")
    binding = binding or {}
    unknown = [k for k in binding if k not in FIELDS]
    if unknown:
        raise ValueError(f"binding: {str(unknown[0])[:30]} is not a binding field. Use endpoint_id, model_id and effort.")
    chosen_endpoint = _same("endpoint_id", binding.get("endpoint_id"), endpoint_id)
    chosen_model = _same("model_id", _same("model_id", binding.get("model_id"), binding.get("model")), _same("model_id", model_id, model))
    chosen_effort = _same("effort", binding.get("effort"), effort)
    if chosen_endpoint is None and chosen_model is None and chosen_effort is None:
        return None
    if not isinstance(chosen_endpoint, str) or not chosen_endpoint.strip() or len(chosen_endpoint) > 120:
        raise ValueError("binding: choose a model connection (endpoint_id) with the model or effort.")
    if chosen_model is not None and (not isinstance(chosen_model, str) or not _MODEL.fullmatch(chosen_model)):
        raise ValueError("binding: model_id is a model id from the connection's list.")
    if chosen_effort is not None and (not isinstance(chosen_effort, str) or not _EFFORT.fullmatch(chosen_effort)):
        raise ValueError("binding: effort is a level name such as low, medium or high.")
    return {"endpoint_id": chosen_endpoint, **({"model_id": chosen_model} if chosen_model else {}),
            **({"effort": chosen_effort} if chosen_effort else {})}


def efforts_of(endpoint: dict, model_id: Optional[str] = None) -> list[str]:
    """The thinking levels a connection's model publishes ([] when it publishes none)."""
    from core import cli_env, model_catalog
    if endpoint.get("kind") not in model_catalog.CATALOG_KINDS:
        return []
    try:
        owner = cli_env.account_for_endpoint(endpoint)
    except cli_env.SignInUnavailable:
        owner = None
    return list(model_catalog.supported_efforts(endpoint["kind"], model_id or endpoint.get("model"), owner))


def resolve(binding: Optional[dict], need: str = "text") -> Optional[dict]:
    """{endpoint, binding, label} for a normalized binding, or None when there is none. LookupError when the connection
    is not one of this account's or cannot take the task (the person's pick is never swapped); ValueError for a model
    or effort the connection does not offer."""
    if binding is None:
        return None
    from core import cli_env, model_catalog, task_models
    endpoint = task_models.require(need, binding["endpoint_id"])
    model_id = binding.get("model_id")
    if model_id and endpoint.get("kind") in model_catalog.CATALOG_KINDS:
        try:
            owner = cli_env.account_for_endpoint(endpoint)
        except cli_env.SignInUnavailable:
            owner = None
        known = model_catalog.list_models(endpoint["kind"], owner)
        if known and not any(model_id == m.get("id") for m in known):
            raise ValueError("binding: that model is not one this connection offers. Choose another.")
    effort = binding.get("effort")
    if effort and effort not in efforts_of(endpoint, model_id):
        raise ValueError("binding: that thinking effort is not one this model offers. Choose another.")
    label = (endpoint.get("name") or "your model connection") + (f" ({model_id})" if model_id else "")
    return {"endpoint": endpoint, "binding": dict(binding), "label": label}


def to_draft(binding: Optional[dict]) -> Optional[dict]:
    """The shape a style draft stores ({endpoint_id, model?, effort?}, `model` being the older spelling of model_id)."""
    if not binding:
        return None
    return {"endpoint_id": binding["endpoint_id"], **({"model": binding["model_id"]} if binding.get("model_id") else {}),
            **({"effort": binding["effort"]} if binding.get("effort") else {})}


def mirrored(binding: Optional[dict]) -> Optional[dict]:
    """A stored draft binding that also says model_id, so a client reading the shared shape finds it."""
    if not binding:
        return binding
    return {**binding, **({"model_id": binding["model"]} if binding.get("model") and "model_id" not in binding else {})}


# -- the estimate that a start must still match -----------------------------------------------------------------------

def estimate_id(operation: str, *, project_id: str, revision, aspect: str, binding: Optional[dict], terms) -> str:
    """The id of an estimate: stable for the same operation, project revision, aspect, resolved binding and price terms."""
    material = json.dumps({"op": operation, "project": project_id, "revision": revision, "aspect": aspect,
                           "binding": binding or None, "terms": terms}, sort_keys=True, default=str)
    return "est_" + hashlib.sha256(material.encode("utf-8")).hexdigest()[:24]


def check_estimate(given: Optional[str], current: str) -> None:
    """Stale unless `given` is the current id. None given: nothing to check (an older caller)."""
    if given is None:
        return
    if not isinstance(given, str) or not _ESTIMATE.fullmatch(given) or given != current:
        raise Stale()
